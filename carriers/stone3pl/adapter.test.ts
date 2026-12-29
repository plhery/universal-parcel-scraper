import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { recognitionCandidates } from '../../core/recognition/index.js';
import { scanTemplate } from '../../core/status/templates.js';
import { createTracker } from '../../facade/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, STONE3PL_API, Stone3plTracker } from './adapter.js';
import { normalizeStone3plNumber, parseStone3pl, stone3plSigner, stone3plWording } from './parser.js';
import { stone3plStage } from './status.js';

const NUMBER = 'S999999999999999980';
const MISSING = 'S900000000000000002';
type Row = Record<string, unknown>;
type Reply = { code: number; data: { all_data: Row[] } };
const fixture = (name = 'transit') => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const changed = (change: (row: Row) => void) => { const value = fixture(); change(value.data.all_data[0]!); return value; };
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Stone3PL', () => {
  it('keeps origin scans, milestones and onward number without inventing a timezone or ETA', () => {
    const result = parseStone3pl(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'facility - Outbound',
      last_update: null, last_update_local: '2030-01-20T07:36:46', expected_delivery: null,
      destination_country: 'AU', origin_country: 'CN', delivery_tracking_number: 'EJR900000001AU' });
    expect(result.events).toHaveLength(5);
    expect(result.events!.map(event => event.stage)).toEqual(['in_transit', 'registered', 'accepted', 'registered', 'registered']);
    expect(result.events!.every(event => event.local_time && !event.time)).toBe(true);
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result).not.toHaveProperty('delivered_at');
    // The site's own name is no service.
    expect(result).not.toHaveProperty('service_name');
    expect(parseStone3pl(changed(row => { row.shipping_method = 'Synthetic Express Line'; }), NUMBER)).toMatchObject({ service_name: 'Synthetic Express Line' });
  });

  it('keeps destination and origin scans, including the explicit partner, and the signer', () => {
    const result = parseStone3pl(fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivery_carrier: 'australia-post',
      signed_by: 'Synthetic Recipient' });
    expect(result.events).toHaveLength(7);
    expect(result.events![0]).toMatchObject({ description: 'Delivered, signed by Synthetic Recipient', stage: 'delivered',
      stage_source: 'wording:language', local_time: '2030-01-22T12:30:00' });
  });

  it('keeps the stage before the day the container, the vessel or its arrival is expected', () => {
    const wordings = ['Expected container loading from 01-23', 'Expected container loading from 1/23, vessel name and voyage: EXAMPLE VESSEL 001S',
      'Expected departure time: 2030-01-24', 'Expected arrival time at destination country: Feb 6'];
    for (const text of wordings) {
      const result = parseStone3pl(changed(row => { (row.track_info as Row[]).unshift({ ...(row.track_info as Row[])[0]!, t_time: '2030-01-21 09:10:00', text }); }), NUMBER);
      expect(result, text).toMatchObject({ current_stage: 'in_transit', last_status_text: 'facility - Outbound' });
      expect(result.events![0], text).toMatchObject({ description: text });
      expect(result.events![0], text).not.toHaveProperty('stage', 'in_transit');
      expect(statusMapAnswer({ carrier: 'stone3pl', description: text }), text)
        .toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    }
  });

  it('uses no-information front_status rather than raw status 1 or lookup-time dates', async () => {
    const value = fixture('not-found');
    expect(() => parseStone3pl(value, MISSING)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(json(value))).recognize!(MISSING)).resolves.toEqual({ known: false });
    const pending = structuredClone(value); pending.data.all_data[0]!.front_status = 1;
    expect(() => parseStone3pl(pending, MISSING)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('binds the entire identifier and refuses unrelated, ambiguous or truncated matches', () => {
    expect(() => parseStone3pl(fixture(), MISSING)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const duplicate = fixture(); duplicate.data.all_data.push(duplicate.data.all_data[0]!);
    expect(() => parseStone3pl(duplicate, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseStone3pl(changed(row => { row.number = NUMBER + '9'; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseStone3pl(changed(row => { row.number = { value: NUMBER }; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseStone3pl(fixture(), 'EJR900000001AU').canonical_tracking_number).toBe(NUMBER);
  });

  it.each(['2030-02-30 07:36:46', '2030-01-20 24:00:00', '2030-01-20 07:60:00', 'yesterday'])('refuses malformed scan time %s', time => {
    const value = changed(row => { (row.track_info as Row[])[0]!.t_time = time; });
    expect(() => parseStone3pl(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('refuses incomplete histories and does not turn service errors into not-found', () => {
    for (const change of [(row: Row) => { row.track_info = {}; }, (row: Row) => { (row.track_info as Row[])[0]!.text = []; },
      (row: Row) => { row.track_last = [{ t_time: '2030-01-22 08:00:00' }]; }]) {
      expect(() => parseStone3pl(changed(change), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseStone3pl({ code: 1, data: {} }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseStone3pl({ code: 0, data: { all_data: [] } }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('deduplicates exact relays and marks a delivery headline without its scan as partial', () => {
    const value = changed(row => { row.track_last = [(row.track_info as Row[])[0]!]; row.front_status = 3; });
    const result = parseStone3pl(value, NUMBER);
    expect(result.events).toHaveLength(5);
    expect(result).toMatchObject({ current_stage: 'delivered', summary_only: true, last_update: null });
  });

  it('keeps the bucket of an old order whose one row, clocked at the lookup, says its history is gone', () => {
    const notice = 'Please contact customer service to view the details of this order';
    const old = (front: number) => changed(row => {
      row.track_info = [{ t_time: '2030-06-01 10:57:01', text: notice, status: 1 }];
      row.track_last = { '-1': { t_time: '' }, 0: { t_time: '' } };
      Object.assign(row, { status: 2, front_status: front, track_desc: notice });
    });
    expect(parseStone3pl(old(3), NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', summary_only: true,
      last_status_text: notice, last_update: null, last_update_local: null, events: [] });
    // In the transit bucket the notice says nothing of the parcel.
    expect(() => parseStone3pl(old(1), NUMBER)).toThrow(NoHistoryError);
  });

  it('keeps the page\'s pick-up bucket over a scan worded as transit', () => {
    const value = changed(row => { row.front_status = 2; });
    expect(parseStone3pl(value, NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', summary_only: true });
    delete value.data.all_data[0]!.front_status; value.data.all_data[0]!.status = 25;
    expect(parseStone3pl(value, NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup' });
  });

  it('keeps a row that only names who signed, and leaves the stage to the scans beside it', () => {
    const value = changed(row => { row.track_last = [{ t_time: '2030-01-22 10:05:00', text: 'Signed by: Jane Example', status: 3 },
      { t_time: '2030-01-22 10:00:00', text: 'Delivered', status: 3 }]; row.front_status = 3; });
    const result = parseStone3pl(value, NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: 'Jane Example' });
    expect(result.events![0]).toMatchObject({ description: 'Signed by: Jane Example' });
    expect(result.events![0]).not.toHaveProperty('stage');
  });

  it('does not turn destination milestone objects into scans or discard the origin history', () => {
    const value = changed(row => { row.track_last = { '-1': { t_time: '2030-01-21 04:54:49' }, '0': { t_time: '' } }; });
    expect(parseStone3pl(value, NUMBER)).toMatchObject({ events: expect.any(Array), last_update_local: '2030-01-20T07:36:46' });
    expect(parseStone3pl(value, NUMBER).events).toHaveLength(5);
  });

  it('uses the injected transport, User-Agent, form encoding and lookup budget', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture()));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await new Stone3plTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(NUMBER, { budgetMs: 1000.5 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(STONE3PL_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'User-Agent': 'SyntheticHost/1.0', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ 'data[0][number]': NUMBER, 'data[0][i]': '0' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'stone3pl', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it.each([404, 405, 410, 302, 429])('preserves HTTP %s as a failure without retrying a response', async status => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }));
    await expect(new Stone3plTracker({ fetcher }).fetch(NUMBER)).rejects.not.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('distinguishes a blocked HTML reply from a missing parcel', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('<title>Just a moment</title><div>cf-turnstile</div>'));
    await expect(new Stone3plTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('makes a low-confidence suggestion and parses official tracking links', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', candidates: expect.arrayContaining(['stone3pl']) });
    expect(parseTrackingInput(`https://stone3pl.com/?route=services/track&nums=${NUMBER}`)).toMatchObject({ trackingNumber: NUMBER, carrier: 'stone3pl' });
    expect(normalizeStone3plNumber(' s999 999999999999980 ')).toBe(NUMBER);
    expect(() => normalizeStone3plNumber('S123&other=1')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(stone3plWording('Delivered, signed by Synthetic Recipient')).toBe('Delivered, signed by Synthetic Recipient');
    expect(stone3plSigner('Delivered, signed by: Synthetic Recipient, front door')).toBe('Synthetic Recipient');
    expect(stone3plSigner('Delivered, signed by 0000')).toBe('');
    expect(stone3plWording('Delivered, call +61 400 000 000')).toBe('Delivered, call +61 400 000 000');
    expect(statusMapAnswer({ carrier: 'stone3pl', providerCode: '1', description: 'Pickup Scan +61 400 000 000' })).toMatchObject({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'stone3pl', providerCode: '1', description: 'Pickup Scan' })).toMatchObject({ kind: 'mapped', stage: 'accepted' });
  });

  it("moves the parcel on through the ports, both clearances, the hand-over to the last-mile carrier and its arrival scan", () => {
    expect(['Arrived at domestic terminal station', 'Port of departure', 'International shipment release - Export', 'Port of departure - Departure',
      'Port of destination - Arrival', 'International shipment release - Import', 'Pick up by local carrier at destination port',
      'Batch delivery to carrier'].map(stone3plStage)).toEqual(Array(8).fill('in_transit'));
    expect(statusMapAnswer({ carrier: 'stone3pl', providerCode: '1', description: 'Arrival Scan' })).toMatchObject({ kind: 'mapped', stage: 'in_transit' });
    // The parcel missing from its batch at the destination port.
    expect(statusMapAnswer({ carrier: 'stone3pl', providerCode: '1', description: 'Shortage' })).toMatchObject({ kind: 'mapped', stage: 'exception' });
  });

  it('reads a scan by the map after the place it names first, not after a head the wording rules read', () => {
    expect(['Synthetic Town, Shipping inbound in sorting center', 'ABC, Arrived at origin facility', 'ABC, Departed from sort facility',
      'Waiting for the flight', 'International flight has departed'].map(stone3plStage)).toEqual(Array(5).fill('in_transit'));
    expect(stone3plStage('Returned, Arrived at origin facility')).toBeUndefined();
    expect(stone3plStage('Some Long Synthetic Place Name, Arrived at origin facility')).toBeUndefined();
  });

  it("reads an air line's scans from its data to DHL eCommerce's hand-over in the United States", () => {
    const stage = (description: string) => statusMapAnswer({ carrier: 'stone3pl', providerCode: '1', description });
    expect(['Parcel Data Received', 'Parcel information received'].map(stage)).toEqual(Array(2).fill({ kind: 'mapped', stage: 'registered' }));
    expect(stage('Synthetic Town Parcel received at Synthetic Town Sorting Centre.')).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(['Synthetic Town Parcel processed at Synthetic Town Sorting Centre.', 'Synthetic Town Parcel departure in Synthetic Town Sorting Centre.',
      'Parcel departure in Transit Facility, Parcel Departure', 'Parcel is leaving Airport, Parcel Leaving Port', 'Custom clearance completed',
      'Parcel arrives at Airport, Parcel Arrival', 'ABC Depart from the destination distribution center.',
      'In transit, Cargo is handed over to delivery network.', 'Example Town, ZZ, US PACKAGE RECEIVED AT DHL ECOMMERCE DISTRIBUTION CENTER',
      'Example Town, ZZ, US PROCESSED',
      'Example Town, ZZ, US TENDERED TO DELIVERY SERVICE PROVIDER, ALLOW 1-3 DAYS FOR UPDATES FOR PACKAGES WITHIN THE US',
      // DHL eCommerce's label and its wait for the parcel, written while the line holds it.
      'Example Town, ZZ, US LABEL CREATED', 'Example Town, ZZ, US EN ROUTE TO DHL ECOMMERCE OR AWAITING PROCESSING',
    ].map(stage)).toEqual(Array(13).fill({ kind: 'mapped', stage: 'in_transit' }));
    // The German partner's collection at the line's hub and its trips between its hubs, the hubs in brackets.
    expect(['Hub Nord 【Beispielstadt】【Hub Nord】Ihr Sendung wurde abgeholt.', 'Hub# 【Beispielstadt】Die Sendung ist bei【Hub Ost】 angekommen.',
      'Hub Ost 【Beispielstadt】Die Sendung hat【Hub Ost】verlassen. Weiterversand nach【Hub Süd】'].map(stage))
      .toEqual(Array(3).fill({ kind: 'mapped', stage: 'in_transit' }));
    expect(stage('Hub Nord 【Beispielstadt】Die Sendung wurde zugestellt.')).toEqual({ kind: 'unknown' });
    // The customs broker at the destination, in the line's spelling.
    expect(stage('Customs clearance agent received the shipment in destnation country.')).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(stone3plStage('Returned, ZZ, US PROCESSED')).toBeUndefined();
  });

  it("dates the rows it copies from DHL eCommerce in the United States and J&T Express Germany by their digits' UTC time", () => {
    const read = (rows: ReadonlyArray<readonly [string, string]>) => parseStone3pl(changed(row => {
      row.track_last = rows.map(([t_time, text]) => ({ t_time, text, status: 1 }));
    }), NUMBER);
    const states = read([['2030-01-22 23:05:48', 'Atlanta, GA, US TENDERED TO DELIVERY SERVICE PROVIDER, ALLOW 1-3 DAYS FOR UPDATES FOR PACKAGES WITHIN THE US'],
      ['2030-01-22 20:40:53', 'Synthetic Town, ZZ, US PROCESSED']]);
    expect(states).toMatchObject({ last_update: '2030-01-22T18:05:48-05:00', current_stage: 'in_transit' });
    expect(states).not.toHaveProperty('last_update_local');
    expect(states.events!.slice(0, 2)).toMatchObject([{ time: '2030-01-22T18:05:48-05:00', location: 'Atlanta, GA, US' }, { time: '2030-01-22T20:40:53Z' }]);
    // The line's own rows before the landing stay on China's clock, not on the town's.
    expect(states.events![2]).toMatchObject({ local_time: '2030-01-20T07:36:46', time: '2030-01-20T07:36:46+08:00', time_zone_basis: 'carrier' });
    const landed = read([['2030-01-22 20:40:53', 'Atlanta, GA, US PROCESSED'], ['2030-01-22 10:00:00', 'Pick up by local carrier at destination port'],
      ['2030-01-21 10:00:00', 'Port of departure - Departure']]);
    expect(landed.events!.slice(1, 3).map(event => [event.local_time, event.time])).toEqual([
      ['2030-01-22T10:00:00', undefined], ['2030-01-21T10:00:00', '2030-01-21T10:00:00+08:00']]);
    // DHL eCommerce names its town for the label and the wait too, while the parcel is still in China.
    const awaited = read([['2030-01-24 07:00:00', 'Parcel arrives at Airport, Parcel Arrival'],
      ['2030-01-23 06:00:00', 'Atlanta, GA, US EN ROUTE TO DHL ECOMMERCE OR AWAITING PROCESSING'],
      ['2030-01-22 21:00:00', 'Parcel is leaving Airport, Parcel Leaving Port'], ['2030-01-21 14:00:00', 'Atlanta, GA, US LABEL CREATED']]);
    expect(awaited.events!.slice(0, 4).map(event => [event.local_time, event.time])).toEqual([['2030-01-24T07:00:00', undefined],
      [undefined, '2030-01-23T01:00:00-05:00'], ['2030-01-22T21:00:00', '2030-01-22T21:00:00+08:00'], [undefined, '2030-01-21T09:00:00-05:00']]);
    const germany = read([['2030-01-22 13:20:00', 'Delivered,C.HUB001 Ihr Paket wurde erfolgreich zugestellt.'],
      ['2030-01-22 08:10:00', 'C.HUB001 Die Sendung von 【C.HUB001】 in 【Beispielstadt】 ist unterwegs zur Zustellung.Bei Problemen oder Beschwerden rufen Sie bitte unsere Hotline an'],
      ['2030-01-22 04:01:19', 'C.HUB001 【Beispielstadt】Die Sendung ist bei【C.HUB001】 angekommen.'],
      ['2030-01-21 11:22:33', 'Die Auftragsdaten für diese Sendung wurden elektronisch an J&T Express übermittelt'],
      ['2030-01-21 11:22:33', 'Synthetic Town Parcel received at Synthetic Town Sorting Centre.']]);
    expect(germany.events!.slice(0, 5).map(event => [event.time ?? event.local_time, event.stage])).toEqual([
      ['2030-01-22T14:20:00+01:00', 'delivered'], ['2030-01-22T09:10:00+01:00', 'out_for_delivery'], ['2030-01-22T05:01:19+01:00', 'in_transit'],
      // The order's data goes to J&T as the line receives the parcel, on the line's clock.
      ['2030-01-21T11:22:33', 'registered'], ['2030-01-21T11:22:33', 'accepted']]);
  });

  it("reads J&T Express Australia's scans at the site they open with, on the clock J&T's own tracker gives them", () => {
    const read = (rows: ReadonlyArray<readonly [string, string]>) => parseStone3pl(changed(row => {
      row.track_last = rows.map(([t_time, text]) => ({ t_time, text, status: 1 })); row.track_info = [];
    }), NUMBER);
    const picked = 'The parcel has been successfully picked up and is being prepared for transportation.';
    const sent = 'The parcel is dispatched from the transit center to the next destination';
    const result = read([['2030-01-22 15:40:12', `EXAMPLE.HUB ${sent}`], ['2030-01-22 10:05:06', `SYDNEY-HUB ${sent}`],
      ['2030-01-22 08:07:09', `EXAMPLE.HUB ${picked} Customer service:130000`],
      ['2030-01-21 13:14:15', 'SYDNEY, NEW SOUTH WALES, AU Delivered to local carrier']]);
    expect(result.events!.map(event => [event.time ?? event.local_time, event.location, event.description, event.stage])).toEqual([
      ['2030-01-22T15:40:12+10:00', 'EXAMPLE.HUB', sent, 'in_transit'], ['2030-01-22T11:05:06+11:00', 'SYDNEY-HUB', sent, 'in_transit'],
      // J&T's pickup is the line's hand-over to it, as in the row before, not the parcel's acceptance.
      ['2030-01-22T08:07:09+10:00', 'EXAMPLE.HUB', picked, 'in_transit'],
      ['2030-01-21T13:14:15', 'SYDNEY, NEW SOUTH WALES, AU', 'Delivered to local carrier', 'in_transit']]);
    expect(result.events!.every(event => event.stage_source === 'carrier_map')).toBe(true);
    // The rows as an earlier release stored them, by the map.
    for (const description of [`EXAMPLE.HUB ${sent}`, `EXAMPLE.HUB ${picked} Customer service:130000`, 'SYDNEY, NEW SOUTH WALES, AU Delivered to local carrier']) {
      expect(statusMapAnswer({ carrier: 'stone3pl', providerCode: '1', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // A sentence other carriers write too is no word of J&T's: its row keeps its clock and words.
    expect(read([['2030-01-22 15:40:12', 'EXAMPLE.HUB Your parcel has been delivered.']]).events![0])
      .toMatchObject({ local_time: '2030-01-22T15:40:12', description: 'EXAMPLE.HUB Your parcel has been delivered.', stage: 'delivered' });
  });

  it('reads the rows it copies from YunExpress without the place they open with, on that place\'s clock', () => {
    const rows: ReadonlyArray<readonly [string, string]> = [['2030-01-27 11:20:30', 'SYDNEY, NEW SOUTH WALES, AU Collected at Cargo Terminal'],
      ['2030-01-26 19:10:00', 'AU International flight has arrived'],
      ['2030-01-26 17:05:10', 'SYDNEY, NEW SOUTH WALES, AU Clearance processing completed - Import'],
      ['2030-01-26 16:50:10', 'SYDNEY, NEW SOUTH WALES, AU Arrived at the warehouse of Customs Broker'],
      ['2030-01-26 16:05:10', 'SYDNEY, NEW SOUTH WALES, AU Start Customs Clearance'],
      ['2030-01-25 21:30:00', 'International flight has departed'],
      ['2030-01-25 14:20:00', 'Mainland China, CN Clearance processing completed - Export'],
      ['2030-01-25 08:40:00', 'Mainland China, CN The country of origin commences customs declaration.'],
      ['2030-01-24 21:15:00', 'Mainland China, CN Arrived at origin facility'], ['2030-01-24 14:00:00', 'Shipment information received']];
    const result = parseStone3pl(changed(row => {
      row.track_last = []; row.track_info = rows.map(([t_time, text]) => ({ t_time, text, status: 1 }));
    }), NUMBER);
    const dated = dateLocalClocks('stone3pl', result, Date.parse('2030-01-28T00:00:00Z'));
    expect(dated.events!.map(event => [event.time, event.location, event.description, event.stage])).toEqual([
      ['2030-01-27T11:20:30+11:00', 'SYDNEY, NEW SOUTH WALES, AU', 'Collected at Cargo Terminal', 'in_transit'],
      ['2030-01-26T19:10:00+11:00', 'AU', 'International flight has arrived', 'in_transit'],
      ['2030-01-26T17:05:10+11:00', 'SYDNEY, NEW SOUTH WALES, AU', 'Clearance processing completed - Import', 'in_transit'],
      ['2030-01-26T16:50:10+11:00', 'SYDNEY, NEW SOUTH WALES, AU', 'Arrived at the warehouse of Customs Broker', 'customs'],
      ['2030-01-26T16:05:10+11:00', 'SYDNEY, NEW SOUTH WALES, AU', 'Start Customs Clearance', 'customs'],
      ['2030-01-25T21:30:00+08:00', undefined, 'International flight has departed', 'in_transit'],
      ['2030-01-25T14:20:00+08:00', 'Mainland China, CN', 'Clearance processing completed - Export', 'in_transit'],
      ['2030-01-25T08:40:00+08:00', 'Mainland China, CN', 'The country of origin commences customs declaration.', 'in_transit'],
      ['2030-01-24T21:15:00+08:00', 'Mainland China, CN', 'Arrived at origin facility', 'in_transit'],
      ['2030-01-24T14:00:00+08:00', undefined, 'Shipment information received', 'registered'],
    ]);
    expect(result.events!.every(event => event.stage_source === 'carrier_map')).toBe(true);
    expect(result.events!.filter(event => !scanTemplate('stone3pl', { providerCode: '1', description: event.description!, stage: event.stage! }))
      .map(event => event.description)).toEqual(['Arrived at origin facility']);
    // The whole sentence, as an earlier release kept it, reads the same.
    expect(statusMapAnswer({ carrier: 'stone3pl', providerCode: '1', description: 'sydney, new south wales, au start customs clearance' })).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(['In Start Customs Clearance today', 'Returned, AU Customs Cleared', 'XQ Start Customs Clearance'].map(stone3plStage)).toEqual([undefined, undefined, undefined]);
  });

  it('works through the public tracker with universal providers disabled', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture()));
    const answer = await createTracker({ providers: [], fetcher }).track({ number: NUMBER, carrier: 'stone3pl' });
    expect(answer).toMatchObject({ carrier: 'stone3pl', source: 'stone3pl', result: { current_stage: 'in_transit', events: expect.any(Array) } });
    expect(answer.result.events).toHaveLength(5);
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(json(fixture()))).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('confirms a suggested shape before automatic tracking and excludes generic partner numbers from preflight', async () => {
    expect(recognitionCandidates(NUMBER).map(candidate => candidate.carrier)).toContain('stone3pl');
    expect(recognitionCandidates('EJR900000001AU').map(candidate => candidate.carrier)).not.toContain('stone3pl');
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture()));
    const answer = await createTracker({ providers: [], fetcher }).track({ number: NUMBER });
    expect(answer).toMatchObject({ carrier: 'stone3pl', source: 'stone3pl' });
    expect(answer.result.events).toHaveLength(5);
  });

  it('does not start a request when the caller has cancelled', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const controller = new AbortController(); controller.abort();
    await expect(new Stone3plTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toBeDefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
