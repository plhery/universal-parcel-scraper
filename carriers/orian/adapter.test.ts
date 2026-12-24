import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ORIAN_API } from './adapter.js';
import { normalizeOrianNumber, orianSearchKey, parseOrianSearch, parseOrianShipment } from './parser.js';
import { orianStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

type Reply = Record<string, unknown> & { Shipments?: Record<string, unknown>[]; Milestones?: Record<string, unknown>[];
  Events?: Record<string, unknown>[]; ShipmentList?: Record<string, unknown> | null };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const edited = (name: string, edit: (reply: Reply) => void) => {
  const reply = JSON.parse(fixture(name)) as Reply;
  edit(reply);
  return JSON.stringify(reply);
};
// Synthetic house numbers; the archived reply's is the public sample in numbers.json.
const NUMBER = '507318264-1';
const OTHER = '507318264-9';
const ARCHIVED = '535821090-0';
const KEY = 'ab12ab12ab12ab12ab12ab12ab12ab12';
const SEARCH_URL = `${ORIAN_API}/GetShipments?&Tenant=126&SearchKey=${NUMBER}&CaptchaCode=&CaptchaKey=`;
const SHIPMENT_URL = `${ORIAN_API}/GetShipment/?SecurityKey=${KEY}&tenant=126`;

const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1.0' });
const response = (body: string, init: ResponseInit = {}) => new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8' }, ...init });
/** The search answers `search`, the details `shipment`. */
const replying = (search: string, shipment = fixture('shipment-in-transit.json'), init: { search?: ResponseInit; shipment?: ResponseInit } = {}) =>
  vi.fn<typeof fetch>().mockImplementation(async (input) => (String(input).includes('/GetShipments?')
    ? response(search, init.search) : response(shipment, init.shipment)));

describe('Orian e-commerce tracker', () => {
  it('accepts a house number with or without its hyphen and searches it as the tracker prints it', () => {
    for (const raw of [NUMBER, '5073182641', ' 5073 18264 1 ', '507-318-264-1']) {
      expect(normalizeOrianNumber(raw)).toBe('5073182641');
      expect(orianSearchKey(raw)).toBe(NUMBER);
    }
    for (const raw of ['507318264', '507318264-12', 'X07318264-1', '']) {
      expect(() => normalizeOrianNumber(raw), raw).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('searches, then opens the listed shipment by its key, with plain JSON GETs', async () => {
    const fetcher = replying(fixture('search.json'));
    await carrier(fetcher).track({ number: '5073182641' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([SEARCH_URL, SHIPMENT_URL]);
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { Accept: 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
      expect(init!.headers).not.toHaveProperty('Cookie');
    }
  });

  it('reads the milestones done and the events as scans on Orian\'s wall clocks, the highest milestone as the status', async () => {
    const result = await carrier(replying(fixture('search.json'))).track({ number: NUMBER });
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', last_status_text: 'Arrived at Destination',
      provider_code: '23', last_update: null, last_update_local: '2030-03-04T06:45:00', expected_delivery: '2030-03-06',
      weight_kg: 1.35, destination_country: 'IL', sender_name: 'Synthetic Store',
    });
    expect(result.events).toEqual([
      { local_time: '2030-03-04T06:45:00', description: 'Arrived at Destination', provider_code: '23', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2030-03-03T13:05:00', description: 'התרה מוקדמת', provider_code: '1-353486', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2030-03-02T10:20:00', description: 'Created', provider_code: '22', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    expect(result).not.toHaveProperty('delivered_at');
    expect(result).not.toHaveProperty('summary_only');
    // Neither the ports nor the milestones' generic notes.
    expect(JSON.stringify(result)).not.toMatch(/Synthetic (?:Origin|Destination)|Shipment|released|arrived in/);
  });

  it('reads the consignee, the locker and an event’s notes', () => {
    const result = parseOrianShipment(edited('shipment-in-transit.json', (reply) => {
      Object.assign((reply as unknown as { ShipmentList: Record<string, unknown> }).ShipmentList, { ConsigneeName: 'Jane Example',
        LockerName: 'Example Locker', LockerCode: 'SYNTHETIC-CODE', LockerCity: 'Example Town', LockerAddress: '1 Example Street' });
      Object.assign(reply.Events![0]!, { Notes: 'Synthetic note' });
    }), NUMBER);
    expect(result).toMatchObject({ receiver_name: 'Jane Example', pickup_point: 'Example Locker\n1 Example Street, Example Town' });
    expect(result.events![1]).toMatchObject({ description: 'התרה מוקדמת (Synthetic note)', stage: 'in_transit', stage_source: 'carrier_map' });
    expect(statusMap.stage(null, 'delivered (synthetic note)')).toBe('delivered');
    expect(JSON.stringify(result)).not.toContain('SYNTHETIC-CODE');
  });

  it('reads a delivered shipment, its milestone name trimmed, without an estimate', () => {
    const result = parseOrianShipment(fixture('shipment-delivered.json'), NUMBER);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', provider_code: '26',
      last_update_local: '2030-03-06T14:32:00', expected_delivery: null,
    });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2030-03-06T14:32:00', 'Delivered', 'delivered'],
      ['2030-03-06T08:10:00', 'Out for Delivery', 'out_for_delivery'],
      ['2030-03-05T11:00:00', 'Cleared from Customs', 'in_transit'],
      ['2030-03-04T06:45:00', 'Arrived at Destination', 'in_transit'],
      ['2030-03-03T13:05:00', 'התרה מוקדמת', 'in_transit'],
      ['2030-03-02T10:20:00', 'Created', 'registered'],
    ]);
    expect(result).not.toHaveProperty('delivered_at');
  });

  it('tells a step listed as a milestone and as an event of the same minute once, by the milestone', () => {
    const event = (EventTypeId: string, LocalName: string, EventDatetime: string, Notes = '') => ({ EventTypeId, LocalName, EventDatetime, Notes });
    const told = (...events: ReturnType<typeof event>[]) => parseOrianShipment(edited('shipment-delivered.json', (reply) => { reply.Events = events; }), NUMBER)
      .events!.map(({ description }) => description);
    const milestones = ['Delivered', 'Out for Delivery', 'Cleared from Customs', 'Arrived at Destination', 'Created'];
    expect(told(event('1-353498', 'POD - Package Delivered', '2030-03-06T14:32:00'), event('1-309586', 'המשלוח על שליח בדרך ליעד', '2030-03-06T08:10:30'),
      event('1-309584', 'RSG', '2030-03-05T11:00:00'), event('1-309631', 'המשלוח הגיע לישראל', '2030-03-04T06:45:00'),
      event('1-366306', 'Data Received', '2030-03-02T10:20:00'))).toEqual(milestones);
    // An event of another minute, with notes of its own or beside another milestone is a scan.
    expect(told(event('1-353498', 'POD - Package Delivered', '2030-03-06T14:40:00'))).toEqual(['POD - Package Delivered', ...milestones]);
    expect(told(event('1-353498', 'POD - Package Delivered', '2030-03-06T14:32:00', 'Synthetic note')))
      .toEqual(['Delivered', 'POD - Package Delivered (Synthetic note)', ...milestones.slice(1)]);
    expect(told(event('1-309584', 'RSG', '2030-03-04T06:45:00'))).toEqual([...milestones.slice(0, 4), 'RSG', 'Created']);
  });

  it('keeps a clock that states its offset as an instant, and the delivery\'s then', () => {
    const result = parseOrianShipment(edited('shipment-delivered.json', (reply) => {
      reply.Milestones![0]!.Date = '2030-03-06T12:32:00Z';
    }), NUMBER);
    expect(result).toMatchObject({ last_update: '2030-03-06T12:32:00Z', delivered_at: '2030-03-06T12:32:00Z' });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events![0]).toEqual({ time: '2030-03-06T12:32:00Z', description: 'Delivered', provider_code: '26', stage: 'delivered', stage_source: 'carrier_map' });
  });

  it('orders the status by milestone weight, drops repeated scans and lets a further-along event name it', () => {
    const shuffled = parseOrianShipment(edited('shipment-in-transit.json', (reply) => {
      reply.Milestones!.reverse();
      reply.Events!.push({ ...reply.Events![0]! });
    }), NUMBER);
    expect(shuffled).toMatchObject({ last_status_text: 'Arrived at Destination', provider_code: '23' });
    expect(shuffled.events).toHaveLength(3);

    const eventsOnly = parseOrianShipment(edited('shipment-in-transit.json', (reply) => {
      for (const milestone of reply.Milestones!) Object.assign(milestone, { Done: false, Date: null });
    }), NUMBER);
    expect(eventsOnly).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'התרה מוקדמת' });
    expect(eventsOnly).toHaveProperty('provider_code', '1-353486');

    // Without the arrival milestone, Created is the highest done, and the early customs release after it names the status.
    const inactive = parseOrianShipment(edited('shipment-in-transit.json', (reply) => { reply.Milestones![3]!.InActive = true; }), NUMBER);
    expect(inactive).toMatchObject({ last_status_text: 'התרה מוקדמת', provider_code: '1-353486', current_stage: 'in_transit', status: 'in_transit' });
    const created = parseOrianShipment(edited('shipment-in-transit.json', (reply) => {
      reply.Milestones![3]!.InActive = true;
      reply.Events = reply.Events!.filter((event) => event.EventTypeId !== '1-353486');
    }), NUMBER);
    expect(created).toMatchObject({ last_status_text: 'Created', provider_code: '22', current_stage: 'registered', status: 'pending' });

    const undated = parseOrianShipment(edited('shipment-in-transit.json', (reply) => {
      for (const milestone of reply.Milestones!) milestone.Date = null;
      reply.Events = [];
    }), NUMBER);
    expect(undated).toMatchObject({ last_status_text: 'Arrived at Destination', summary_only: true, last_update: null, events: [] });
    expect(undated).not.toHaveProperty('last_update_local');

    const blank = edited('shipment-in-transit.json', (reply) => {
      for (const milestone of reply.Milestones!) Object.assign(milestone, { Done: false, Date: null });
      reply.Events = null as never;
    });
    expect(() => parseOrianShipment(blank, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
  });

  it('takes the delivery milestone\'s estimate when the shipment gives none, and only kilograms', () => {
    const result = parseOrianShipment(edited('shipment-in-transit.json', (reply) => {
      reply.ShipmentList!.DeliveredEstimationDate = null;
      Object.assign(reply.Milestones![0]!, { IsEstimation: true, EstimationDate: '2030-03-07T00:00:00' });
      reply.ShipmentList!.GrossWeightUnitCode = 'LB';
    }), NUMBER);
    expect(result).toMatchObject({ expected_delivery: '2030-03-07' });
    expect(result).not.toHaveProperty('weight_kg');
    const none = parseOrianShipment(edited('shipment-in-transit.json', (reply) => { reply.ShipmentList!.DeliveredEstimationDate = null; }), NUMBER);
    expect(none.expected_delivery).toBeNull();
  });

  it('answers not found only on an empty search without a CAPTCHA', async () => {
    const fetcher = replying(fixture('search-not-found.json'));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(carrier(replying(fixture('search-captcha.json'))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    const invalid = edited('search.json', (reply) => { reply.InvalidCaptcha = true; });
    await expect(carrier(replying(invalid)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    const withoutFlag = edited('search-not-found.json', (reply) => { delete reply.CaptchaRequired; });
    await expect(carrier(replying(withoutFlag)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    const withoutList = edited('search-not-found.json', (reply) => { reply.Shipments = null as never; });
    await expect(carrier(replying(withoutList)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('follows only the one shipment that carries the whole number', async () => {
    // Asked for another number, the search's only shipment proves nothing.
    await expect(carrier(replying(fixture('search.json'))).track({ number: OTHER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const other = { House: OTHER, CustomerReference: OTHER, SecurityKey: 'b'.repeat(32) };
    const listed = (...shipments: Record<string, unknown>[]) => edited('search.json', (reply) => {
      reply.Shipments = shipments.map((shipment) => ({ ...reply.Shipments![0]!, ...shipment }));
    });
    const fetcher = replying(listed(other, {}));
    await carrier(fetcher).track({ number: NUMBER });
    expect(String(fetcher.mock.calls[1]![0])).toBe(SHIPMENT_URL);
    // A customer reference counts as the house does; the same shipment listed twice is one.
    await expect(carrier(replying(listed({ House: OTHER }, {}))).track({ number: NUMBER })).resolves.toMatchObject({ provider_code: '23' });
    await expect(carrier(replying(listed({}, { SecurityKey: KEY.toUpperCase() }))).track({ number: NUMBER })).resolves.toMatchObject({ provider_code: '23' });
    await expect(carrier(replying(listed({}, { SecurityKey: 'c'.repeat(32) }))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    // The details must answer for the number too.
    const another = edited('shipment-in-transit.json', (reply) => { Object.assign(reply.ShipmentList!, { House: OTHER, CustomerReference: OTHER }); });
    await expect(carrier(replying(fixture('search.json'), another)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const missing = edited('shipment-in-transit.json', (reply) => { reply.ShipmentList = null; });
    await expect(carrier(replying(fixture('search.json'), missing)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('reads the archived public search reply', () => {
    expect(parseOrianSearch(fixture('search-archived.json'), ARCHIVED)).toBe('5ea1c0de'.repeat(4));
  });

  it('keeps failure kinds and never names the shipment key', async () => {
    const track = (fetcher: typeof fetch) => carrier(fetcher).track({ number: NUMBER });
    await expect(track(replying('<html><title>Just a moment...</title></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(replying('<html>Error</html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(replying('[]'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(replying(fixture('search.json'), '<html><body>Server Error</body></html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(replying(fixture('search.json'), '{"Message":"An error has occurred."}'))).rejects.toMatchObject({ kind: 'schema' });
    for (const status of [404, 410, 302]) {
      await expect(track(replying('', '', { search: { status } }))).rejects.toMatchObject({ kind: 'transport', status });
    }
    await expect(track(replying(fixture('search.json'), '', { shipment: { status: 404 } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(replying('', '', { search: { status: 403 } }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(replying('', '', { search: { status: 429 } }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(track(replying('', '', { search: { status: 503 } }))).rejects.not.toMatchObject({ kind: 'not_found' });
    await expect(track(replying('', '', { search: { status: 500 } }))).rejects.toMatchObject({ kind: 'indeterminate' });

    const badKey = edited('search.json', (reply) => { reply.Shipments![0]!.SecurityKey = `${KEY}zz`; });
    await expect(track(replying(badKey))).rejects.toMatchObject({ kind: 'schema' });
    const badClock = edited('shipment-in-transit.json', (reply) => { reply.Events![0]!.EventDatetime = '2030-03-03T25:05:00'; });
    await expect(track(replying(fixture('search.json'), badClock))).rejects.toMatchObject({ kind: 'schema' });
    const badMilestone = edited('shipment-in-transit.json', (reply) => { reply.Milestones![4]!.Done = 'yes'; });
    await expect(track(replying(fixture('search.json'), badMilestone))).rejects.toMatchObject({ kind: 'schema' });

    for (const shipment of [badClock, '{}', 'not json']) {
      const error = await track(replying(fixture('search.json'), shipment)).catch((caught: unknown) => caught);
      expect(JSON.stringify({ message: (error as Error).message, error })).not.toContain(KEY);
    }
  });

  it('recognizes a house number Orian lists and declines one it does not', async () => {
    await expect(carrier(replying(fixture('search.json'))).recognize!(NUMBER, {})).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2030-03-04T06:45:00' });
    await expect(carrier(replying(fixture('search-not-found.json'))).recognize!(NUMBER, {})).resolves.toEqual({ known: false });
    await expect(carrier(replying(fixture('search.json'))).recognize!('507318264', {})).resolves.toEqual({ known: false });
  });

  it('stages each wording statuses.json records, by name rather than milestone id', () => {
    for (const { code, wording, stage } of statuses.entries as { code?: string; wording: string; stage: string }[]) {
      expect(statusMap.stage(code ?? null, wording.toLocaleLowerCase('en-US')), wording).toBe(stage);
      expect(orianStage(code ?? null, wording), wording).toEqual({ stage, source: 'carrier_map' });
    }
    // The same milestone under the earlier list's id and the current one.
    expect(statusMap.stage('1', 'created')).toBe('registered');
    expect(statusMap.stage('22', 'created')).toBe('registered');
    expect(statusMap.stage('1-353486', 'synthetic wording')).toBe('in_transit');
    // Other wording falls to the shared rules.
    expect(orianStage(null, 'Out for delivery to the locker')).toMatchObject({ stage: 'out_for_delivery' });
    expect(orianStage(null, 'Xyzzy')).toBeNull();
  });
});
