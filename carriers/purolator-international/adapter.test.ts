import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { parseTrackingInput } from '../../core/detection/parse.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizePurolatorInternationalNumber, parsePurolatorInternational, PUROLATOR_INTERNATIONAL_LOOKUP,
  PUROLATOR_INTERNATIONAL_PAGE, purolatorInternationalSearch } from './adapter.js';

// Made-up numbers: the synthetic PuroPost parcel's, a house waybill's, and one the service answers as unknown.
const NUMBER = '4012345678901234';
const WAYBILL = 'PI99000017';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = () => JSON.parse(text('found.json')) as Record<string, unknown>;
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const scan = (status: string, day: string, clock: string | null, zone: string | null, location = '') => ({
  hwb: WAYBILL, statusDateLocal: `${day}T00:00:00`, statusTimeLocal: clock, statusTimeZone: zone, status, location, isStatus: true,
  consigneeName: 'SYNTHETIC CONSIGNEE', signatureName: null, hasDeliverySignature: false,
});
// A courier shipment of a house waybill, delivered, with no PuroPost leg.
const delivered = () => ({ ...found(), hwb: WAYBILL, quickTrackShipmentTitle: WAYBILL, isCanadaPost: false, externalUrl: null,
  productCategoryName: 'Courier', deliveredBy: '', shipmentTrackingStatus: 'delivered', status: 'Shipment delivered',
  podName: 'J SYNTHETIC', shipmentDeliveryPostalCode: 'A1A1A1', destination: { name: 'YYC', cityCode: 'YYC', city: 'CALGARY', state: 'AB', zip: 'A1A 1A1' }, dueDate: '2026-01-09T00:00:00', statuses: [
    scan('Shipment picked up', '2026-01-05', '14:02', 'EST', 'JAMESTOWN, NY'),
    scan('Arrived at facility', '2026-01-06', '08:15', 'EST', 'BUFFALO, NY'),
    scan('Shipment delivered', '2026-01-08', '11:40', 'MST', 'CALGARY, AB'),
    scan('Cleared customs', '2026-01-07', '09:05', null, 'MISSISSAUGA, ON'),
  ] });

describe('Purolator International', () => {
  it('takes the company’s name, apart from Purolator, and claims no shape', () => {
    expect(carrierIdFromName('Purolator International')).toBe('purolator-international');
    expect(carrierIdFromName('Purolator')).toBe('purolator');
    for (const number of [NUMBER, WAYBILL]) expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('purolator-international');
  });

  it('takes the number from the tracker’s links', () => {
    for (const link of [`https://purolator.ts2000.net/login/quicktrack/${WAYBILL}/3`,
      `https://purolator.ts2000.net/Login/QuickTrack/?iframe=1&SearchOn=Multi&SearchFor=${WAYBILL}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ carrier: 'purolator-international', trackingNumber: WAYBILL });
    }
  });

  it('asks the quick-track service with the search its page sends, and reads an empty result as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(text('not-found.json')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${NUMBER.slice(0, 8)} ${NUMBER.slice(8)} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(PUROLATOR_INTERNATIONAL_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', Referer: PUROLATOR_INTERNATIONAL_PAGE } });
    expect(JSON.parse(String(init!.body))).toEqual(purolatorInternationalSearch(NUMBER));
    expect(purolatorInternationalSearch(NUMBER)).toEqual({ trackingNumber: NUMBER, searchType: 0, searchTypeId: 0, startIndex: 0,
      limit: 10_000, search: NUMBER, sort: null, quickTrackType: 0 });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(text('not-found.json')));
    await expect(adapter(environment(unknown)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads a PuroPost parcel’s first scan on its named zone and names Canada Post as the delivery partner under its number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(text('found.json')));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(result.events).toEqual([{ time: '2026-01-05T09:30:00-05:00', description: 'Electronic information submitted by shipper',
      stage: 'registered', stage_source: 'carrier_map' }]);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map', provider_code: 'created',
      last_status_text: 'Electronic information submitted by shipper', last_update: '2026-01-05T09:30:00-05:00', expected_delivery: null,
      destination_country: 'CA', delivery_carrier: 'canada-post', delivery_tracking_number: NUMBER, service_name: 'PuroPost' });
    expect(normalizeCarrierResult(result)).toMatchObject({ delivery_carrier: 'canada-post', delivery_tracking_number: NUMBER });
    expect(deliveryHandoff('purolator-international', NUMBER, result)).toEqual({ carrier: 'canada-post', number: NUMBER, basis: 'partner' });
  });

  it('takes Canada Post’s number from the tracker’s link to its page when it differs', () => {
    const payload = { ...found(), externalUrl: 'https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=7000000000000017' };
    expect(parsePurolatorInternational(payload, NUMBER)).toMatchObject({ delivery_carrier: 'canada-post', delivery_tracking_number: '7000000000000017' });
    // A link to anywhere else leaves the number asked.
    const elsewhere = { ...found(), externalUrl: 'https://example.com/track?searchFor=7000000000000017' };
    expect(parsePurolatorInternational(elsewhere, NUMBER)).toMatchObject({ delivery_tracking_number: NUMBER });
  });

  it('reads a delivered shipment newest first, keeping a clock without a zone as a wall clock, with the consignee and their town', () => {
    const result = parsePurolatorInternational(delivered(), WAYBILL);
    expect(result.events!.map(({ time, local_time: local, location, description, stage }) => [time ?? local, location, description, stage])).toEqual([
      ['2026-01-08T11:40:00-07:00', 'CALGARY, AB', 'Shipment delivered', 'delivered'],
      ['2026-01-07T09:05:00', 'MISSISSAUGA, ON', 'Cleared customs', 'in_transit'],
      ['2026-01-06T08:15:00-05:00', 'BUFFALO, NY', 'Arrived at facility', 'in_transit'],
      ['2026-01-05T14:02:00-05:00', 'JAMESTOWN, NY', 'Shipment picked up', 'accepted'],
    ]);
    expect(result.events![1]).not.toHaveProperty('time');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'delivered', signed_by: 'J SYNTHETIC', service_name: 'Courier',
      last_update: '2026-01-08T11:40:00-07:00', expected_delivery: null });
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result).toMatchObject({ receiver_name: 'SYNTHETIC CONSIGNEE', receiver_address: 'CALGARY, AB A1A 1A1' });
    // A scan's place names the town; the postcode and the names are the owner's alone.
    expect(viewerText(result)).not.toMatch(/SYNTHETIC|A1A/);
    const nameless = { ...delivered(), destination: { city: '', state: 'AB', zip: 'A1A 1A1' }, statuses: delivered().statuses.map((row) => ({ ...row, consigneeName: null })) };
    for (const field of ['receiver_name', 'receiver_address']) expect(parsePurolatorInternational(nameless, WAYBILL)).not.toHaveProperty(field);
  });

  it('keeps the seconds a scan date carries, and its clock when the scan has none of its own', () => {
    const payload = { ...delivered(), statuses: [
      { ...scan('Arrived at sort facility', '2026-01-07', '07:40', null, 'OTTAWA, ON'), statusDateLocal: '2026-01-07T07:40:57' },
      { ...scan('Label information electronically submitted', '2026-01-05', null, null, 'Unknown'), statusDateLocal: '2026-01-05T14:33:09' },
      { ...scan('Arrived at Terminal Location', '2026-01-06', '21:26', null), statusDateLocal: '2026-01-06T05:00:00' },
    ] };
    expect(parsePurolatorInternational(payload, WAYBILL).events!.map(({ local_time: local, stage, stage_source: source }) => [local, stage, source])).toEqual([
      ['2026-01-07T07:40:57', 'in_transit', 'carrier_map'],
      ['2026-01-06T21:26:00', 'in_transit', 'carrier_map'],
      ['2026-01-05T14:33:09', 'registered', 'carrier_map'],
    ]);
  });

  it('lets a scan further along than the shipment status lead, and keeps the due day of an open shipment', () => {
    const payload = { ...delivered(), shipmentTrackingStatus: 'in transit', status: 'Out for delivery', statuses: [
      scan('Arrived at facility', '2026-01-07', '06:10', 'MST', 'CALGARY, AB'),
      scan('Out for delivery', '2026-01-08', '07:55', 'MST', 'CALGARY, AB'),
    ] };
    const result = parsePurolatorInternational(payload, WAYBILL);
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-01-09' });
    expect(result).not.toHaveProperty('signed_by');
    // Behind the status, the status leads.
    expect(parsePurolatorInternational({ ...payload, statuses: [scan('Arrived at facility', '2026-01-07', '06:10', 'MST')] }, WAYBILL))
      .toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
  });

  it('never reads another shipment, an empty result with data, or a reply without its flag as the parcel', () => {
    expect(() => parsePurolatorInternational(found(), WAYBILL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePurolatorInternational({ ...found(), hasResult: false }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const unflagged = found();
    delete unflagged.hasResult;
    expect(() => parsePurolatorInternational(unflagged, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePurolatorInternational({ ...found(), statuses: [{ ...scan('In transit', '2026-13-01', '10:00', 'EST') }] }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a refusal, a rate limit, a browser check and a moved service apart from a missing shipment', async () => {
    const track = (body: BodyInit, init: ResponseInit = {}) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body, init))))
      .track({ number: NUMBER });
    await expect(track('Forbidden', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track('', { status: 429 })).rejects.toMatchObject({ kind: 'rate_limited' });
    // Cloudflare's check page for a burst of lookups comes with a 429.
    await expect(track('<html><title>Just a moment...</title></html>', { status: 429, headers: { 'content-type': 'text/html', 'retry-after': '60' } }))
      .rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 60_000 });
    await expect(track('<html><title>Just a moment...</title></html>', { headers: { 'content-type': 'text/html' } })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track('<html>maintenance</html>', { headers: { 'content-type': 'text/html' } })).rejects.toMatchObject({ kind: 'schema' });
    await expect(track('', { status: 302, headers: { location: 'https://purolator.ts2000.net/' } })).rejects.not.toMatchObject({ kind: 'not_found' });
  });

  it('asks nothing for a number the tracker cannot take', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['1234', 'PI 99000017!', 'X'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizePurolatorInternationalNumber(' pi-9900 0017 ')).toBe('PI-99000017');
  });
});
