import { describe, expect, it } from 'vitest';
import { parseAsendiaGlobalResponse, asendiaBrowser } from './browser.js';
import type { TrawlClient } from '../../core/transport/trawl.js';
import { asendiaTrackingApiUrl } from './probe.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';

const number = 'ASE00000000';
const parcel = () => ({ tracking_id: number, status: 'Delivered', destination_country_name: 'France',
  recipient_name: 'SAMPLE RECIPIENT', recipient_address: '1 Sample Street, 00000 Sample Town', order_id: 'PRIVATE' });
const payload = () => ({ context_code: 1000, data: [parcel()] });
describe('Asendia global portal', () => {
  it('keeps a verified current status as a summary when recipient verification hides history', () => {
    const result = parseAsendiaGlobalResponse({ ...payload(), verification_methods: { postal_code: true } }, number);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', summary_only: true, events: [], last_update: null,
      receiver_name: 'SAMPLE RECIPIENT', receiver_address: '1 Sample Street, 00000 Sample Town' });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    const anonymous: Record<string, unknown> = { ...parcel() };
    delete anonymous.recipient_name;
    delete anonymous.recipient_address;
    const bare = parseAsendiaGlobalResponse({ context_code: 1000, data: [anonymous] }, number);
    expect([bare.receiver_name, bare.receiver_address]).toEqual([undefined, undefined]);
  });
  it('requires an explicit successful empty result, and binds positive results to the full identifier', () => {
    expect(() => parseAsendiaGlobalResponse({ context_code: 1000, data: [] }, number)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    for (const value of [{ data: [] }, { context_code: 1100, data: [] }, { context_code: 1000 },
      { context_code: 1000, data: [{ ...parcel(), tracking_id: 'ASE00000001' }] },
      { context_code: 1000, data: [parcel(), parcel()] }]) {
      expect(() => parseAsendiaGlobalResponse(value, number)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });
  it('reads the one parcel a customer reference names, under its last-mile number', () => {
    const reference = 'AW999999901';
    const named = parseAsendiaGlobalResponse({ context_code: 1000, data: [{ tracking_id: 'H9999999999999999901', status: 'Delivered' }] }, reference);
    expect(named).toMatchObject({ status: 'delivered', current_stage: 'delivered', summary_only: true, events: [],
      delivery_tracking_number: 'H9999999999999999901' });
    expect(deliveryHandoff('asendia', reference, named)).toEqual({ carrier: 'hermes-de', number: 'H9999999999999999901', basis: 'reference' });
    expect(parseAsendiaGlobalResponse({ context_code: 1000, data: [{ ...parcel(), tracking_id: reference }] }, reference).delivery_tracking_number).toBeUndefined();
    expect(parseAsendiaGlobalResponse({ context_code: 1000, data: [{ tracking_id: 'H9999999999999999901', status: 'Delivered' }] }, 'BOOM999999901'))
      .toMatchObject({ status: 'delivered', delivery_tracking_number: 'H9999999999999999901' });
    for (const data of [[{ tracking_id: 'H9999999999999999901', status: 'Delivered' }, { tracking_id: 'H9999999999999999902', status: 'Delivered' }],
      [{ tracking_id: 'H-1', status: 'Delivered' }], [{ status: 'Delivered' }]]) {
      expect(() => parseAsendiaGlobalResponse({ context_code: 1000, data }, reference)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseAsendiaGlobalResponse({ context_code: 1000, data: [{ tracking_id: 'H9999999999999999901', status: 'Delivered' }] }, 'AW99999990'))
      .toThrowError(expect.objectContaining({ kind: 'schema' }));
  });
  it('reads the public client event fields without inventing offsets for wall clocks', () => {
    const result = parseAsendiaGlobalResponse({ context_code: 1000, data: [{ ...parcel(), events: [
      { event_time: '2026-01-01T10:00:00', harmonized_label: 'In transit', location_name: 'Paris', recipient_email: 'PRIVATE' },
      { event_time: '2026-01-02T11:00:00', harmonized_label: 'Delivered', location_name: 'Lyon' },
    ] }] }, number);
    expect(result.events).toMatchObject([{ local_time: '2026-01-02T11:00:00', stage: 'delivered' }, { local_time: '2026-01-01T10:00:00' }]);
    expect(result.events![0]!.time).toBeUndefined(); expect(result.last_update).toBeNull();
    expect(result.last_update_local).toBe('2026-01-02T11:00:00'); expect(result.summary_only).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });
  it('reads the data, the label and the manifest sent before Asendia has the parcel as registered', () => {
    const at = (event_time: string, harmonized_label: string) => ({ event_time, harmonized_label, location_name: '' });
    const result = parseAsendiaGlobalResponse({ context_code: 1000, data: [{ ...parcel(), status: 'Pending', events: [
      at('2026-01-05T08:00:00Z', 'Electronic notification received'), at('2026-01-05T08:00:00Z', 'Label printed'),
      at('2026-01-05T17:30:00Z', 'Manifest created'), at('2026-01-06T09:15:00Z', 'Check-in Asendia facility')] }] }, number);
    expect(result.events!.map(({ description, stage }) => [description, stage]).sort()).toEqual([
      ['Check-in Asendia facility', 'accepted'], ['Electronic notification received', 'registered'],
      ['Label printed', 'registered'], ['Manifest created', 'registered']]);
  });
  it("reads a scan in the Netherlands on Amsterdam's clock when it is labelled UTC, and keeps any other label", () => {
    const at = (event_time: string, location_name: string) => ({ event_time, harmonized_label: 'Transport to delivery centre', location_name });
    const result = parseAsendiaGlobalResponse({ context_code: 1000, data: [{ ...parcel(), events: [
      at('2026-01-05T08:00:00Z', 'KOREA (REPUBLIC OF)'), at('2026-01-06T09:15:00Z', 'Example,NETHERLANDS'), at('2026-01-07T09:15:00+01:00', 'Example,NETHERLANDS'),
      { ...at('2026-07-08T09:15:00Z', 'EXAMPLE, NETHERLANDS'), harmonized_label: 'Arrived at delivery centre' }, { ...at('2026-07-09T02:15:00Z', 'Example, NL'), harmonized_label: 'Sorting in hub' },
    ] }] }, number);
    expect(result.events!.map(event => [event.time, event.stage])).toEqual([['2026-07-09T02:15:00+02:00', 'in_transit'], ['2026-07-08T09:15:00+02:00', 'in_transit'],
      ['2026-01-07T09:15:00+01:00', 'in_transit'], ['2026-01-06T09:15:00+01:00', 'in_transit'], ['2026-01-05T08:00:00Z', 'in_transit']]);
  });
  it("reads a scan in France on France's clock when it is labelled UTC, however the portal writes the place", () => {
    const at = (event_time: string, location_name: string, harmonized_label = 'Transport') => ({ event_time, harmonized_label, location_name });
    const result = parseAsendiaGlobalResponse({ context_code: 1000, data: [{ ...parcel(), events: [
      at('2026-01-06T08:20:00Z', 'Example,FRANCE'), at('2026-01-07T08:20:00Z', 'Example, FR'), at('2026-01-08T08:20:00+01:00', 'Example, FR'),
      at('2026-01-09T08:20:00Z', 'Francheville, BE'), at('2026-07-09T08:20:00Z', 'Example, FR,EXAMPLE', 'Sorting in hub'),
    ] }] }, number);
    expect(result.events!.map(event => [event.time, event.description, event.stage])).toEqual([['2026-07-09T08:20:00+02:00', 'Sorting in hub', 'in_transit'],
      ['2026-01-09T08:20:00Z', 'Transport', 'in_transit'], ['2026-01-08T08:20:00+01:00', 'Transport', 'in_transit'],
      ['2026-01-07T08:20:00+01:00', 'Transport', 'in_transit'], ['2026-01-06T08:20:00+01:00', 'Transport', 'in_transit']]);
  });
  it('reads a parcel for another country as on its way while the portal calls it out for delivery in the Netherlands', () => {
    const at = (event_time: string, location_name: string, harmonized_label: string) => ({ event_time, harmonized_label, location_name });
    const read = (events: unknown[], country: string | undefined = 'France', status = 'In Delivery') => {
      const result = parseAsendiaGlobalResponse({ context_code: 1000, data: [{ ...parcel(), status, destination_country_name: country, events }] }, number);
      return [result.status, result.current_stage, result.last_status_text, ...result.events!.map(event => event.stage)];
    };
    const transport = at('2026-01-06T15:00:00Z', 'Example,NETHERLANDS', 'Transport to delivery centre');
    const round = at('2026-01-06T18:00:00Z', 'Example,NETHERLANDS', 'Out for delivery');
    expect(read([transport])).toEqual(['in_transit', 'in_transit', 'Transport to delivery centre', 'in_transit']);
    expect(read([transport, round])).toEqual(['in_transit', 'in_transit', 'Out for delivery', 'in_transit', 'in_transit']);
    // The destination country's own round, a Dutch parcel's, one whose destination the portal does not name, and any other status.
    expect(read([transport, round, at('2026-01-08T08:00:00Z', 'Example, FR', 'Out for delivery')]))
      .toEqual(['out_for_delivery', 'out_for_delivery', 'In Delivery', 'out_for_delivery', 'in_transit', 'in_transit']);
    expect(read([transport, round], 'Netherlands')).toEqual(['out_for_delivery', 'out_for_delivery', 'In Delivery', 'out_for_delivery', 'in_transit']);
    expect(read([transport, round], '')).toEqual(['out_for_delivery', 'out_for_delivery', 'In Delivery', 'out_for_delivery', 'in_transit']);
    expect(read([transport, round], 'France', 'Delivered')).toEqual(['delivered', 'delivered', 'Delivered', 'in_transit', 'in_transit']);
    expect(read([])).toEqual(['out_for_delivery', 'out_for_delivery', 'In Delivery']);
  });
  it('rejects empty or malformed history clocks instead of losing scans', () => {
    for (const events of [null, [{}], [{ event_time: 'invalid', harmonized_label: 'Delivered' }]]) {
      expect(() => parseAsendiaGlobalResponse({ context_code: 1000, data: [{ ...parcel(), events }] }, number))
        .toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });
  it('classifies captured refusal, missing request binding and malformed replies separately', async () => {
    const signal = new AbortController().signal;
    for (const [status, body, binding, kind] of [[403, null, number, 'challenge'], [429, null, number, 'rate_limited'],
      [200, JSON.stringify({ context_code: 1000, data: [] }), 'ASE00000001', 'challenge'],
      [200, '{}', number, 'schema']] as const) {
      const trawl = { scrape: async () => ({ capturedResponses: [{ url: asendiaTrackingApiUrl(), status, body,
        trackingNumberSubmitted: binding, truncated: false, base64Encoded: false, error: null }] }) } as unknown as TrawlClient;
      await expect(asendiaBrowser(trawl, number, signal, 5000)).rejects.toMatchObject({ kind });
    }
  });
  it('opens the scans with the delivery postcode and keeps the status when the portal refuses it', async () => {
    const signal = new AbortController().signal;
    const entry = (body: unknown, postcodeSubmitted?: boolean) => ({ url: asendiaTrackingApiUrl(), status: 200, body: JSON.stringify(body),
      trackingNumberSubmitted: number, truncated: false, base64Encoded: false, error: null, ...(postcodeSubmitted ? { postcodeSubmitted } : {}) });
    const locked = entry({ ...payload(), verification_methods: { postal_code: true } });
    const scans = { context_code: 1000, data: [{ ...parcel(), events: [{ event_time: '2026-01-02T11:00:00', harmonized_label: 'Delivered' }] }] };
    const urls: string[] = [];
    const trawl = (rows: unknown[]) => ({ scrape: async (request: { url: string }) => { urls.push(request.url); return { capturedResponses: rows }; } }) as unknown as TrawlClient;
    await expect(asendiaBrowser(trawl([locked, entry(scans, true)]), number, signal, 5000, 'AB1 2CD'))
      .resolves.toMatchObject({ status: 'delivered', events: [{ local_time: '2026-01-02T11:00:00' }] });
    expect(urls[0]).toBe(`https://track.asendia.com/track/${number}#trawl-postcode=AB1%202CD`);
    for (const refusal of [entry({ context_code: 1100, data: null }, true), { ...entry(scans, true), status: 403, body: null }]) {
      await expect(asendiaBrowser(trawl([locked, refusal]), number, signal, 5000, '00000'))
        .resolves.toMatchObject({ status: 'delivered', summary_only: true, events: [] });
    }
    // Scans captured without a supplied postcode are not this lookup's answer.
    await expect(asendiaBrowser(trawl([locked, entry(scans, true)]), number, signal, 5000))
      .resolves.toMatchObject({ summary_only: true });
    expect(urls.at(-1)).toBe(`https://track.asendia.com/track/${number}`);
  });
});
