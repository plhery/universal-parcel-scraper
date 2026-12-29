import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { activeRequirements } from '../../core/catalog/index.js';
import { capabilityUrlAddress, capabilityUrlFromAddress, capabilityUrlTakesAddress, carrierCapabilityUrl, normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { UniversalTracker } from '../../providers/universal.js';
import { adapter, TRANS_O_FLEX_API, transOFlexQuery, transOFlexSearchUrl } from './adapter.js';
import { normalizeTransOFlexNumber, parseTransOFlex } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

// Invented numbers in the three shapes the tracker takes; the fixtures are synthetic.
const BARCODE = '900000000000000014910115';
const SEVENTEEN = '90000000000000001';
const REF = '9000000001';
const HOUSE = '12a';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (response: () => Response) => vi.fn<typeof fetch>(async () => response());
const link = (query: string) => `https://www.trans-o-flex.com/sendungsverfolgung/tracking?${query}`;

describe('trans-o-flex inputs', () => {
  it('takes a ten-digit reference and the seventeen or twenty-four digits of the barcode', () => {
    expect(normalizeTransOFlexNumber('90000000000-0000014910115')).toBe(BARCODE);
    expect(normalizeTransOFlexNumber(` ${REF} `)).toBe(REF);
    expect(normalizeTransOFlexNumber(SEVENTEEN)).toBe(SEVENTEEN);
    for (const other of ['', '123456789', '90000000000000000149101150', 'ABCDEFGHIJ']) {
      expect(() => normalizeTransOFlexNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('reads the postcode from the whole barcode and asks only for the house number then', () => {
    expect(transOFlexQuery({ number: BARCODE, houseNumber: ` ${HOUSE} ` })).toEqual({ ref: BARCODE, type: 'barcode', zip: '10115', streetno: HOUSE });
    expect(() => transOFlexQuery({ number: BARCODE })).toThrow(expect.objectContaining({ kind: 'input_required', field: 'houseNumber' }));
    // A typed postcode does not override the one the barcode carries.
    expect(transOFlexQuery({ number: BARCODE, postcode: '1010', houseNumber: '7/1' })).toMatchObject({ zip: '10115', streetno: '7/1' });
  });

  it('asks for the postcode and house number of a reference, the barcode\'s seventeen digits or another barcode', () => {
    for (const number of [REF, SEVENTEEN, '900000000000000010000000']) {
      expect(() => transOFlexQuery({ number, houseNumber: HOUSE }), number).toThrow(expect.objectContaining({ kind: 'input_required', field: 'postcode' }));
      expect(() => transOFlexQuery({ number, postcode: '10115' }), number).toThrow(expect.objectContaining({ kind: 'input_required', field: 'houseNumber' }));
    }
    // The tracker's form sends whatever is typed as a reference, an Austrian postcode included.
    expect(transOFlexQuery({ number: REF, postcode: ' 1010 ', houseNumber: '12 - 14' })).toEqual({ ref: REF, type: 'ref', zip: '1010', streetno: '12 - 14' });
    expect(transOFlexQuery({ number: SEVENTEEN, postcode: '10115', houseNumber: '3' })).toMatchObject({ type: 'ref' });
  });

  it('refuses a postcode or house number that is not one, without repeating it', () => {
    for (const postcode of ['101', '101155', 'SW1A 1AA']) {
      expect(() => transOFlexQuery({ number: REF, postcode, houseNumber: HOUSE })).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    for (const houseNumber of ['Hauptstraße 5', 'abc', '123456', '12abc']) {
      const error = (() => { try { transOFlexQuery({ number: BARCODE, houseNumber }); return undefined; } catch (caught) { return caught as Error; } })();
      expect(error, houseNumber).toMatchObject({ kind: 'invalid_input' });
      expect(error!.message).not.toContain(houseNumber);
    }
  });

  it('reads the postcode, house number and type a kept shipper link carries, after the typed ones', () => {
    const kept = link(`ref=${REF}&type=ref&zip=1010&streetno=7%2F1`);
    expect(transOFlexQuery({ number: REF, trackingUrl: kept })).toEqual({ ref: REF, type: 'ref', zip: '1010', streetno: '7/1' });
    expect(transOFlexQuery({ number: REF, trackingUrl: kept, postcode: '10115', houseNumber: '2' })).toMatchObject({ zip: '10115', streetno: '2' });
    // A link for another number gives nothing.
    expect(() => transOFlexQuery({ number: REF, trackingUrl: link('ref=9000000009&zip=1010&streetno=1') }))
      .toThrow(expect.objectContaining({ kind: 'input_required', field: 'postcode' }));
    expect(transOFlexSearchUrl(transOFlexQuery({ number: REF, trackingUrl: kept })))
      .toBe(`${TRANS_O_FLEX_API}?ref=${REF}&type=ref&zip=1010&streetno=7%2F1&lang=de&detailed=true`);
  });
});

describe('trans-o-flex detection', () => {
  it('suggests trans-o-flex first for twenty-four digits that end in 49 and a postcode, behind InPost\'s own prefixes', () => {
    expect(detectCarrierMatch('289999999999999994910115')).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: ['trans-o-flex'] });
    expect(detectCarrierMatch('289999999999999994910115').candidates[0]).toBe('trans-o-flex');
    expect(detectCarrierMatch('629999999999999994910115').candidates.slice(0, 2)).toEqual(['inpost', 'trans-o-flex']);
    for (const number of ['289999999999999994810115', '28999999999999999491011', '2899999999999999949101150']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('trans-o-flex');
    }
  });
});

describe('trans-o-flex catalog inputs', () => {
  it('offers the house number for every shape and the postcode where the barcode carries none', () => {
    expect(activeRequirements('trans-o-flex', BARCODE).map(({ field }) => field)).toEqual(['houseNumber', 'trackingUrl']);
    for (const number of [REF, SEVENTEEN, '900000000000000010000000']) {
      expect(activeRequirements('trans-o-flex', number).map(({ field }) => field), number).toEqual(['postcode', 'houseNumber', 'trackingUrl']);
    }
    expect(activeRequirements('trans-o-flex', BARCODE)[0]).toMatchObject({ field: 'houseNumber', validator: 'houseNumber', optional: true,
      showsMore: true, maxLength: 10 });
    expect(activeRequirements('trans-o-flex', REF)[0]).toMatchObject({ field: 'postcode', validator: 'swissOrFrancePostcode', optional: true, showsMore: true });
    expect(activeRequirements('trans-o-flex', '90000000000001')).toEqual([]);
  });

  it('checks a house number without repeating it, and keeps it for the carriers that read one only', () => {
    expect(normalizeCarrierInputs('trans-o-flex', BARCODE, '', '', '', '  12   A ')).toEqual({ trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: '12 A' });
    expect(normalizeCarrierInputs('trans-o-flex', REF, '', '1010', '', '7/1')).toEqual({ trackingUrl: null, postcode: '1010', phoneDigits: null, houseNumber: '7/1' });
    // Both are optional: a parcel saved without them goes to the other sources.
    expect(normalizeCarrierInputs('trans-o-flex', REF, '', '')).toEqual({ trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: null });
    for (const typed of ['Musterweg 5', '12345678901', '-12']) {
      expect(() => normalizeCarrierInputs('trans-o-flex', BARCODE, '', '', '', typed)).toThrow('trans-o-flex takes a house number such as 12, 12a or 12-14');
    }
    expect(() => normalizeCarrierInputs('dpd-de', '01000000000001', '', '01001', '', '12')).toThrow('A house number is not used');
    expect(() => normalizeCarrierInputs('trans-o-flex', BARCODE, '', '10115', '', '12')).toThrow('A delivery postcode is not used');
  });

  it('keeps a pasted tracker link with its number, postcode and house number only', () => {
    const pasted = 'https://trans-o-flex.com/sendungsverfolgung/tracking/?type=barcode&ref=90000000000-0000014910115&zip=10115&streetno=12a&utm_source=mail';
    expect(carrierCapabilityUrl('trans-o-flex', BARCODE, pasted)).toBe(link(`ref=${BARCODE}&type=barcode&zip=10115&streetno=12a`));
    expect(carrierCapabilityUrl('trans-o-flex', BARCODE, link(`ref=${BARCODE}&type=barcode`))).toBe(link(`ref=${BARCODE}&type=barcode`));
    // A malformed postcode or house number is left out; the number still names the parcel.
    expect(carrierCapabilityUrl('trans-o-flex', BARCODE, link(`ref=${BARCODE}&zip=1&streetno=Musterweg`))).toBe(link(`ref=${BARCODE}`));
    for (const other of [link('ref=900000000000000014910116'), `https://example.com/sendungsverfolgung/tracking?ref=${BARCODE}`, link('type=barcode')]) {
      expect(() => carrierCapabilityUrl('trans-o-flex', BARCODE, other), other).toThrow(TypeError);
    }
    const detected = parseTrackingInput(link(`ref=${BARCODE}&type=barcode&zip=10115&streetno=12a`));
    expect(detected).toMatchObject({ trackingNumber: BARCODE, carrier: 'trans-o-flex', trackingUrl: link(`ref=${BARCODE}&type=barcode&zip=10115&streetno=12a`) });
  });

  it('builds the link that carries a typed address to the lookup, and reads the address back', () => {
    const typed = { postcode: ' 1010 ', houseNumber: ' 7 / 1' };
    const kept = link(`ref=${REF}&type=ref&zip=1010&streetno=7+%2F+1`);
    expect(capabilityUrlFromAddress('trans-o-flex', REF, typed)).toBe(kept);
    expect(capabilityUrlAddress('trans-o-flex', REF, kept)).toEqual({ postcode: '1010', houseNumber: '7 / 1' });
    expect(normalizeCarrierInputs('trans-o-flex', REF, kept, '')).toMatchObject({ trackingUrl: kept });
    expect(transOFlexQuery({ number: REF, trackingUrl: kept })).toEqual({ ref: REF, type: 'ref', zip: '1010', streetno: '7 / 1' });
    // The barcode carries its own postcode, whatever was typed.
    for (const postcode of ['', '99999']) {
      expect(capabilityUrlFromAddress('trans-o-flex', BARCODE, { postcode, houseNumber: HOUSE })).toBe(link(`ref=${BARCODE}&type=barcode&zip=10115&streetno=12a`));
    }
    for (const part of [{ postcode: '', houseNumber: HOUSE }, { postcode: '10115', houseNumber: '' }, { postcode: '101', houseNumber: HOUSE }, { postcode: '10115', houseNumber: 'Musterweg' }]) {
      expect(capabilityUrlFromAddress('trans-o-flex', SEVENTEEN, part), JSON.stringify(part)).toBeNull();
    }
    expect(capabilityUrlAddress('trans-o-flex', REF, link(`ref=${REF}`))).toEqual({ postcode: '', houseNumber: '' });
    expect(capabilityUrlAddress('trans-o-flex', REF, link('ref=9000000009&zip=1010&streetno=1'))).toBeNull();
    expect([REF, SEVENTEEN, BARCODE, '123'].map((number) => capabilityUrlTakesAddress('trans-o-flex', number))).toEqual([true, true, true, false]);
    for (const other of ['dachser', 'dpd-de', 'no-such-carrier']) {
      expect(capabilityUrlTakesAddress(other, REF), other).toBe(false);
      expect(capabilityUrlFromAddress(other, REF, { postcode: '10115', houseNumber: HOUSE }), other).toBeNull();
      expect(capabilityUrlAddress(other, REF, kept), other).toBeNull();
    }
  });
});

describe('trans-o-flex tracking adapter', () => {
  it('asks its guest search with the number, postcode and house number, and reads a delivered shipment', async () => {
    const fetcher = answering(() => json(fixture('delivered')));
    const result = await carrier(fetcher).track({ number: BARCODE, houseNumber: HOUSE }, { budgetMs: 3000 });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${TRANS_O_FLEX_API}?ref=${BARCODE}&type=barcode&zip=10115&streetno=12a&lang=de&detailed=true`);
    expect(init?.headers).toMatchObject({ Accept: 'application/json' });
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Sendung zugestellt',
      last_update: '2026-03-12T10:41:00+01:00', last_update_local: '2026-03-12T10:41:00', delivered_at: '2026-03-12T10:41:00+01:00',
      expected_delivery: null, receiver_name: 'Erika Mustermann', receiver_address: 'Musterstraße 1\n10115 Berlin', destination_country: 'DE',
      sender_name: 'Beispiel Versand GmbH',
    });
    expect(result).not.toHaveProperty('service_name');
    const events = result.events ?? [];
    expect(events).toHaveLength(4);
    expect(events[0]).toEqual({ time: '2026-03-12T10:41:00+01:00', local_time: '2026-03-12T10:41:00', time_zone: 'Europe/Berlin',
      time_zone_basis: 'carrier', description: 'Sendung zugestellt', location: 'Musterstadt', provider_code: '40', stage: 'delivered',
      stage_source: 'carrier_map' });
    expect(events[3]).toMatchObject({ description: 'Sendung an trans-o-flex übergeben', stage: 'accepted' });
    expect(events[3]).not.toHaveProperty('provider_code');
  });

  it('names the services the tracker\'s mask switches on', () => {
    const payload = JSON.parse(fixture('in-transit'));
    const mask = Array<string>(50).fill('0');
    for (const place of [11, 15, 30]) mask[place] = '1';
    payload.shipments[0].serviceMask = mask.join('');
    expect(parseTransOFlex(payload, REF).service_name).toBe('ThermoMed, Plus12');
  });

  it('reads the step, a repeated autumn hour as its first occurrence, a stated offset and the delivery window', () => {
    const result = parseTransOFlex(JSON.parse(fixture('in-transit')), REF);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', expected_delivery: '2026-10-26 08:00–12:00',
      last_status_text: 'Sendung im Zustellzentrum eingetroffen' });
    const day = JSON.parse(fixture('in-transit'));
    day.shipments[0].timeWindow = 'Zustelldatum: 26.10.2026';
    expect(parseTransOFlex(day, REF).expected_delivery).toBe('2026-10-26');
    expect((result.events ?? []).map((event) => [event.time, event.local_time])).toEqual([
      ['2026-10-25T02:30:00+02:00', '2026-10-25T02:30:00'], ['2026-10-24T19:05:00+02:00', undefined],
    ]);
    expect(result).not.toHaveProperty('delivered_at');
  });

  it('reads a shipment without scans by its step, and one with neither as listed', () => {
    const shipment = (fields: Record<string, unknown>) => ({ shipments: [{ refNumber: REF, ...fields }] });
    expect(parseTransOFlex(shipment({ progress: { code: 40 }, eventList: { list: [] } }), REF)).toMatchObject({
      status: 'out_for_delivery', last_status_text: 'Sendung in Zustellung', last_update: null, events: [] });
    expect(() => parseTransOFlex(shipment({ progress: {}, eventList: null }), REF))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    // A step the tracker has none for leaves the newest staged scan to say.
    const scans = { list: [{ code: '41', date: '2026-03-12T10:41:00', description: 'Beim Nachbarn abgegeben' }] };
    expect(parseTransOFlex(shipment({ progress: { code: 60 }, eventList: scans }), REF)).toMatchObject({ status: 'delivered',
      delivered_at: '2026-03-12T10:41:00+01:00' });
  });

  it('reads an announced shipment by its notice, never as a scan at the moment of the lookup', () => {
    const notice = 'Wir haben Ihre Sendung noch nicht erhalten. Sobald wir Ihre Sendung erhalten haben, sehen Sie den Sendungsverlauf und alle weiteren Ereignisse an dieser Stelle.';
    const row = { code: 'DEFAULT', date: '2026-03-10T09:15:22', location: '', description: notice };
    const shipment = (list: unknown[], fields = {}) => ({ shipments: [{ refNumber: REF, sender: 'Beispiel Versand GmbH',
      timeWindow: 'Zustelldatum: 11.03.2026', eventList: { list }, ...fields }] });
    expect(parseTransOFlex(shipment([row]), REF)).toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: notice, last_update: null, expected_delivery: '2026-03-11', sender_name: 'Beispiel Versand GmbH', summary_only: true, events: [] });
    // A real scan or the tracker's step says more than the notice.
    const scan = { code: 'KWE', date: '2026-03-10T21:40:00', location: 'Musterstadt', description: 'Sendung im Zustellzentrum eingetroffen' };
    expect(parseTransOFlex(shipment([row, scan]), REF)).toMatchObject({ last_status_text: scan.description, events: [{ description: scan.description }] });
    expect(parseTransOFlex(shipment([row], { progress: { code: 20 } }), REF)).toMatchObject({ current_stage: 'in_transit', events: [] });
    // Another row under the notice's code is a scan like any other.
    expect(parseTransOFlex(shipment([{ ...row, date: '2026-03-11T11:10:00', description: 'Sendung zugestellt' }, scan]), REF))
      .toMatchObject({ current_stage: 'delivered', events: [{ description: 'Sendung zugestellt', stage: 'delivered' }, { description: scan.description }] });
    expect(() => parseTransOFlex(shipment([{ ...row, description: 'Hinweis' }]), REF)).toThrow(expect.objectContaining({ reason: 'listed' }));
  });

  it('keeps the one of several shipments that names the number, and calls any other answer ambiguous', () => {
    expect(parseTransOFlex(JSON.parse(fixture('several')), '9000000004')).toMatchObject({ current_stage: 'in_transit',
      last_status_text: 'Sendung ist unterwegs zum Zustellzentrum' });
    expect(() => parseTransOFlex(JSON.parse(fixture('several')), REF))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'several_parcels' }));
    // A package's barcode names the shipment too, its seventeen digits standing for the whole.
    const several = { shipments: [
      { refNumber: '9000000005', packageDetailList: [{ barcode: BARCODE }], progress: { code: 20 } },
      { refNumber: '9000000006', packageDetailList: [{ barcode: '900000000000000024910115' }], progress: { code: 30 } },
    ] };
    expect(parseTransOFlex(several, SEVENTEEN)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Sendung ist unterwegs zum Zustellzentrum' });
  });

  it('reads the service\'s refusals: nothing for that address is inconclusive, never a missing parcel', async () => {
    const notFound = await carrier(answering(() => json(fixture('not-found'), 404))).track({ number: BARCODE, houseNumber: HOUSE }).catch((error: unknown) => error);
    expect(notFound).toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    await expect(carrier(answering(() => json('{"shipments":[]}'))).track({ number: BARCODE, houseNumber: HOUSE }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    await expect(carrier(answering(() => json(fixture('address-required'), 404))).track({ number: BARCODE, houseNumber: HOUSE }))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(carrier(answering(() => json('{"code":2,"type":"error","message":"Zu viele Anfragen"}', 404))).track({ number: BARCODE, houseNumber: HOUSE }))
      .rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('reads a blocked, moved or malformed answer as such, never as a missing parcel', async () => {
    const tracked = (response: () => Response) => carrier(answering(response)).track({ number: BARCODE, houseNumber: HOUSE }, { budgetMs: 3000 });
    await expect(tracked(() => new Response('<html>Not Found</html>', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracked(() => new Response('Forbidden', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracked(() => new Response('<html><title>Just a moment...</title></html>', { status: 200 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracked(() => new Response('', { status: 302, headers: { Location: 'https://example.com/' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracked(() => json('not json'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(tracked(() => json('{"shipments":[{"eventList":{"list":[{"date":"12.03.2026 10:41","description":"Sendung zugestellt"}]}}]}')))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(tracked(() => json('{"shipments":[{"eventList":{"list":[{"date":"2026-03-12T10:41:00","description":""}]}}]}')))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(tracked(() => json('{"shipments":["x"]}'))).rejects.toMatchObject({ kind: 'schema' });
    // A server error keeps its request for diagnosis, the house number redacted.
    const failure = await tracked(() => new Response('busy', { status: 503 })).catch((error: unknown) => error);
    expect(failure).toMatchObject({ status: 503 });
    expect(JSON.stringify(failure)).not.toContain(`streetno=${HOUSE}`);
    expect(JSON.stringify(failure)).toContain('streetno=[redacted]');
  });

  it('asks for a missing input before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).track({ number: BARCODE })).rejects.toMatchObject({ kind: 'input_required', field: 'houseNumber' });
    await expect(carrier(fetcher).track({ number: REF, houseNumber: HOUSE })).rejects.toMatchObject({ kind: 'input_required', field: 'postcode' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('gives the house number to its own lookup only: without it the providers are asked, as before', async () => {
    const asked = vi.spyOn(UniversalTracker.prototype, 'fetchSource');
    const fetcher = vi.fn<typeof fetch>(async (input) => String(input).startsWith(TRANS_O_FLEX_API)
      ? json(fixture('delivered')) : new Response('unavailable', { status: 503 }));
    const tracker = createTracker({ fetcher, providers: ['Ship24', '17TRACK'], env: {
      SHIP24_API_KEY: 'synthetic', SEVENTEEN_TRACK_API_KEY: 'synthetic',
    } });
    await expect(tracker.track({ number: BARCODE, carrier: 'trans-o-flex', houseNumber: HOUSE })).resolves.toMatchObject({
      carrier: 'trans-o-flex', source: 'trans-o-flex', result: { status: 'delivered' } });
    expect(fetcher).toHaveBeenCalledOnce();
    const failure = await tracker.track({ number: BARCODE, carrier: 'trans-o-flex' }).catch((error: unknown) => error) as { attempts: { source: string; kind: string }[] };
    expect(failure.attempts[0]).toMatchObject({ source: 'trans-o-flex', kind: 'input_required' });
    expect(failure.attempts.length).toBeGreaterThan(1);
    expect(fetcher.mock.calls.slice(1).some(([input]) => String(input).startsWith(TRANS_O_FLEX_API))).toBe(false);
    // A shipment the service has nothing for leaves the providers to answer, and they never get the house number.
    fetcher.mockImplementation(async (input) => String(input).startsWith(TRANS_O_FLEX_API)
      ? json(fixture('not-found'), 404) : new Response('unavailable', { status: 503 }));
    await tracker.track({ number: BARCODE, carrier: 'trans-o-flex', houseNumber: '4711b' }).catch(() => undefined);
    expect(asked.mock.calls.length).toBeGreaterThan(1);
    expect(JSON.stringify(asked.mock.calls)).not.toContain('4711b');
    expect(fetcher.mock.calls.filter(([input]) => !String(input).startsWith(TRANS_O_FLEX_API))
      .some(([input, init]) => JSON.stringify([String(input), init?.body ?? '']).includes('4711b'))).toBe(false);
    await expect(tracker.track({ number: BARCODE, carrier: 'trans-o-flex', houseNumber: 'Musterweg' })).rejects.toThrow(TypeError);
    asked.mockRestore();
  });

  it('answers its steps\' wordings and delivery codes by its status map', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'trans-o-flex', providerCode: null, description: entry.wording })).toEqual({ kind: 'mapped', stage: entry.stage });
    }
    expect(statusMapAnswer({ carrier: 'trans-o-flex', providerCode: '42', description: 'Abgestellt' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'trans-o-flex', providerCode: 'KWE', description: 'Eingetroffen' })).toEqual({ kind: 'unknown' });
  });
});
