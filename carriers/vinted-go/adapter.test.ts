import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { createTracker } from '../../facade/index.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { adapter, VINTED_GO_ENDPOINT, VintedGoTracker } from './adapter.js';
import { vintedGoWording, VINTED_GO_LANGUAGES } from './language.js';
import { normalizeVintedGoNumber, parseVintedGo, parseVintedGoMapPoint } from './parser.js';
import { statusMap, vintedGoStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = '1790000000000010';
const READY = '1790000000000028';
const RETURNED = '1790000000000036';
const HANDOVER = '1790000000000044';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: string): Record<string, unknown> => JSON.parse(text(name));
const json = 'application/json; charset=utf-8';
const reply = (name: string, status = 200) => new Response(text(name), { status, headers: { 'Content-Type': json } });
const unknown = () => new Response(null, { status: 404, headers: { 'Content-Type': 'application/json' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const rows = (payload: Record<string, unknown>) => payload.tracking_events as Record<string, unknown>[];

describe('Vinted Go HTTP adapter', () => {
  it('asks the tracking service once for the whole number, in English, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply('delivered'));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new VintedGoTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 1790 0000 0000 0010 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://carrier.vintedgo.com/public/v3/tracking_events/${DELIVERED}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', 'Accept-Language': 'en', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'vinted-go', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('asks the tracking service for a VGS number as printed', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply('delivered'));
    await expect(carrier(fetcher).track({ number: 'vgs 9999 9999 9999 80' })).resolves.toMatchObject({ status: 'delivered' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://carrier.vintedgo.com/public/v3/tracking_events/VGS99999999999980');
  });

  it('asks the tracking service for a VGS number of thirteen digits', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply('delivered'));
    await expect(carrier(fetcher).track({ number: 'VGS9999999999980' })).resolves.toMatchObject({ status: 'delivered' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://carrier.vintedgo.com/public/v3/tracking_events/VGS9999999999980');
  });

  it('asks the tracking service for a code of sixteen capital letters and digits', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply('delivered'));
    await expect(carrier(fetcher).track({ number: 'abc1de2fghijklmn' })).resolves.toMatchObject({ status: 'delivered' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://carrier.vintedgo.com/public/v3/tracking_events/ABC1DE2FGHIJKLMN');
  });

  it('asks the tracking service for the GLS parcel number of a parcel GLS carries into its network', async () => {
    const scans = { tracking_events: [
      { id: 2, message: 'At sorting center in Sample Town, NL', timestamp: '2026-09-12T08:27:24.938Z', group: 'in_transit', state: 'delivery' },
      { id: 1, message: 'Shipment was created. Waiting for carrier to deliver to our network', timestamp: '2026-09-02T14:50:22.540Z',
        group: 'created', state: 'delivery' },
    ], meta: {} };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(scans), { headers: { 'Content-Type': json } }));
    await expect(carrier(fetcher).track({ number: '1234 5678 9011' })).resolves.toMatchObject({ current_stage: 'in_transit',
      events: [{ location: 'Sample Town, NL', stage: 'in_transit' }, { stage: 'registered' }] });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://carrier.vintedgo.com/public/v3/tracking_events/123456789011');
  });

  it('reads a collected parcel newest first, with its locker but without the deadline that is over or its questions', () => {
    const result = parseVintedGo(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Parcel was collected by the recipient', last_update: '2026-09-24T15:02:10.100Z',
      delivered_at: '2026-09-24T15:02:10.100Z', expected_delivery: null, pickup_point: 'Example Market\n1 Example Street, Sampletown, FR' });
    // The bare "Delivered" written within a second of the collection is the same collection.
    expect(result.events!.map((event) => [event.time, event.provider_code, event.stage, event.location ?? null])).toEqual([
      ['2026-09-24T15:02:10.100Z', 'delivery/delivered', 'delivered', null],
      ['2026-09-23T10:15:00Z', 'delivery/ready_for_pickup', 'ready_for_pickup', null],
      ['2026-09-23T06:40:30.500Z', 'delivery/in_transit', 'in_transit', null],
      ['2026-09-22T21:05:12Z', 'delivery/in_transit', 'in_transit', 'Sampleville, FR'],
      ['2026-09-22T09:30:00Z', 'delivery/in_transit', 'in_transit', null],
      ['2026-09-21T18:45:00Z', 'delivery/in_transit', 'in_transit', 'Exampleton, FR'],
      ['2026-09-21T08:20:00Z', 'delivery/shipped', 'accepted', null],
      ['2026-09-20T17:00:00Z', 'delivery/created', 'registered', null],
    ]);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map')).toBe(true);
    const kept = JSON.stringify(result);
    for (const dropped of ['900001', '2026-09-30', 'Example question', 'Example answer']) expect(kept).not.toContain(dropped);
  });

  it('holds back a scan dated after the lookup until it is due', () => {
    // An hour before the sorting centre's scan, then just before it and after it.
    const early = parseVintedGo(fixture('delivered'), DELIVERED, Date.parse('2026-09-22T20:05:12Z'));
    expect(early).toMatchObject({ current_stage: 'in_transit', last_update: '2026-09-22T09:30:00Z' });
    expect(early.events!.map((event) => event.time)).toEqual(['2026-09-22T09:30:00Z', '2026-09-21T18:45:00Z', '2026-09-21T08:20:00Z', '2026-09-20T17:00:00Z']);
    for (const readAt of ['2026-09-22T21:01:00Z', '2026-09-22T22:00:00Z']) {
      expect(parseVintedGo(fixture('delivered'), DELIVERED, Date.parse(readAt)).events![0]).toMatchObject({ time: '2026-09-22T21:05:12Z', location: 'Sampleville, FR' });
    }
  });

  it('names the point a parcel waits at only when its scans send it there, and gives its address', () => {
    expect(parseVintedGo(fixture('ready'), READY)).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup',
      last_status_text: 'Ready to collect at the parcel shop', pickup_point: 'Sample Bakery\n2 Sample Road, Exampleville, PT', pickup_deadline: '2026-10-02T11:00:00.000Z' });
    const redirected = fixture('ready');
    rows(redirected).splice(1, 0, { id: 9000000029, message: 'Parcel redirected to the locker', timestamp: '2026-09-25T09:00:00.000Z',
      metadata: { point_id: 900009 }, banner_message: null, group_header: null, group: 'redirected', state: 'delivery' });
    // The address is the ready scan's own; the name before the redirection was another point's.
    expect(parseVintedGo(redirected, READY).pickup_point).toBe('2 Sample Road, Exampleville, PT');
    const unaddressed = fixture('ready');
    rows(unaddressed)[0]!.metadata = {};
    expect(parseVintedGo(unaddressed, READY).pickup_point).toBe('Sample Bakery');
    // An address that is no text costs the point its address, not the parcel its history.
    for (const address of [{ street: '2 Sample Road' }, ['2 Sample Road'], true]) {
      rows(unaddressed)[0]!.metadata = { address };
      expect(parseVintedGo(unaddressed, READY)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Sample Bakery' });
    }
    // A neighbourhood point is where the recipient goes too.
    const neighbour = fixture('ready');
    rows(neighbour)[0]!.message = 'Ready to collect at the neighbourhood point';
    rows(neighbour)[1]!.message = 'The parcel is on its way to the neighbourhood point (Sample Neighbour)';
    expect(parseVintedGo(neighbour, READY)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Sample Neighbour\n2 Sample Road, Exampleville, PT' });
    const mismatched = fixture('ready');
    rows(mismatched)[1]!.message = 'The parcel is on its way to the locker (Sample Bakery)';
    expect(parseVintedGo(mismatched, READY).pickup_point).toBe('2 Sample Road, Exampleville, PT');
    const moving = fixture('ready');
    rows(moving).shift();
    expect(parseVintedGo(moving, READY)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(parseVintedGo(moving, READY).pickup_point).toBeUndefined();
  });

  it('names a redirected parcel\'s point from the public map, by the id of its ready scan', async () => {
    const page = (point: Record<string, unknown>) => `0:{"P":null}\n2:T12,"points":[\n5:${JSON.stringify(['$', '$L1', null, { points: [
      { id: 900008, point_type: 'locker', name: 'Other point', country_code: 'PT', address: '9 Other Road', city: 'Exampleville' },
      { id: 900002, point_type: 'locker', name: 'Sample Locker ', country_code: 'PT', address: '2 Sample Road', city: 'Exampleville', ...point }] }])}\n`;
    const redirected = fixture('ready');
    rows(redirected).splice(1, 0, { id: 9000000029, message: 'Parcel redirected to the parcel shop', timestamp: '2026-09-25T09:00:00.000Z',
      metadata: { point_id: 900002 }, banner_message: null, group_header: null, group: 'redirected', state: 'delivery' });
    const answers = (payload: unknown, map: () => Response) => vi.fn<typeof fetch>().mockImplementation(async (url) => (
      String(url).startsWith(VINTED_GO_ENDPOINT) ? new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': json } }) : map()));
    const fetcher = answers(redirected, () => new Response(page({})));
    await expect(carrier(fetcher).track({ number: READY })).resolves.toMatchObject({ pickup_point: 'Sample Locker\n2 Sample Road, Exampleville, PT' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[1]![0])).toBe('https://vintedgo.com/en/carrier-locations?country=fr&region=europe&selected_point=900002');
    expect(fetcher.mock.calls[1]![1]?.headers).toMatchObject({ RSC: '1' });
    // The address the scans leave out comes from it too.
    const unaddressed = fixture('ready');
    rows(unaddressed)[0]!.metadata = { point_id: 900002 };
    await expect(carrier(answers(unaddressed, () => new Response(page({})))).track({ number: READY }))
      .resolves.toMatchObject({ pickup_point: 'Sample Bakery\n2 Sample Road, Exampleville, PT' });
    // The map leaves a neighbourhood point unnamed; without the point, or without the map, the scans' own words stand.
    for (const map of [() => new Response(page({ point_type: 'social' })), () => new Response(page({ id: 900003 })), () => new Response('5:["points":['),
      () => new Response(null, { status: 503 }), () => { throw new TypeError('fetch failed'); }]) {
      await expect(carrier(answers(redirected, map)).track({ number: READY }))
        .resolves.toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: '2 Sample Road, Exampleville, PT' });
    }
    // So they do when the map is still silent as the lookup's time runs out.
    const silent = vi.fn<typeof fetch>(async (url, init) => (String(url).startsWith(VINTED_GO_ENDPOINT)
      ? new Response(JSON.stringify(redirected), { status: 200, headers: { 'Content-Type': json } })
      : new Promise((_, reject) => { init!.signal!.addEventListener('abort', () => { reject(init!.signal!.reason); }); })));
    await expect(carrier(silent).track({ number: READY }, { budgetMs: 1_200 }))
      .resolves.toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: '2 Sample Road, Exampleville, PT' });
    expect(silent).toHaveBeenCalledTimes(2);
    // A collected parcel's point that the scans name in full, or one that has no id, asks nothing more.
    rows(redirected)[0]!.metadata = { address: '2 Sample Road, Exampleville, PT', point_id: '900002' };
    for (const payload of [fixture('delivered'), redirected]) {
      const once = answers(payload, () => new Response(page({})));
      await carrier(once).track({ number: READY });
      expect(once).toHaveBeenCalledTimes(1);
    }
    expect(parseVintedGoMapPoint(page({}), '90000')).toBeNull();
  });

  describe('When the point a parcel waits at is open', () => {
    const span = (day: string, open: unknown = '10:30', close: unknown = '17:00') => ({ day, open, close });
    const SPANS = [span('tuesday'), span('friday', '09:00', '12:30'), span('friday', '14:00', '23:59'), span('saturday')];
    const point = (more: Record<string, unknown> = {}) => ({ id: 900002, point_type: 'parcel_shop', name: 'Sample Bakery', country_code: 'PT', address: '2 Sample Road',
      city: 'Exampleville', lat: 38.7, lng: -9.1, business_hours: SPANS, closure_periods: [], operational_status: { status: 'Normal', theme: null, until: null }, ...more });
    const page = (more?: Record<string, unknown>) => `5:${JSON.stringify(['$', '$L1', null, { points: [point(more)] }])}\n`;
    const DAY = [['10:30', '17:00']];
    const WEEK = [[], DAY, [], [], [['09:00', '12:30'], ['14:00', '24:00']], DAY, []];
    // A Saturday, still Friday in the Azores.
    const NOW = Date.parse('2026-09-26T00:30:00Z');
    const hours = (more?: Record<string, unknown>) => parseVintedGoMapPoint(page(more), '900002', NOW)!.hours;
    const answers = (payload: unknown, map: () => Response) => vi.fn<typeof fetch>().mockImplementation(async (url) => (
      String(url).startsWith(VINTED_GO_ENDPOINT) ? new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': json } }) : map()));

    it("comes from the map by the point's id, once a day, and never in recognition", async () => {
      const fetcher = answers(fixture('ready'), () => new Response(page()));
      const tracked = carrier(fetcher);
      const expected = { pickup_point: 'Sample Bakery\n2 Sample Road, Exampleville, PT', pickup_hours: { time_zone: 'Europe/Lisbon', read_at: expect.any(String), week: WEEK } };
      await expect(tracked.track({ number: READY })).resolves.toMatchObject(expected);
      await expect(tracked.track({ number: READY })).resolves.toMatchObject(expected);
      expect(fetcher.mock.calls.filter(([url]) => !String(url).startsWith(VINTED_GO_ENDPOINT))).toHaveLength(1);
      const recognizing = answers(fixture('ready'), () => new Response(page()));
      await expect(carrier(recognizing).recognize!(READY)).resolves.toMatchObject({ known: true });
      expect(recognizing).toHaveBeenCalledTimes(1);
    });

    it('stays out when the map fails, and leaves the rest as it is', async () => {
      const alone = parseVintedGo(fixture('ready'), READY);
      for (const map of [() => new Response(null, { status: 503 }), () => new Response('<html></html>'), () => new Response(page({ id: 900003 })), () => { throw new TypeError('fetch failed'); }]) {
        await expect(carrier(answers(fixture('ready'), map)).track({ number: READY })).resolves.toEqual(alone);
      }
    });

    it('names the days of a closure by their date', () => {
      const closed = { starts_at: '2026-09-28T00:00:00Z', ends_at: '2026-09-29T23:59:59Z' };
      expect(hours({ closure_periods: [closed, closed, { starts_at: '2026-08-01T00:00:00Z', ends_at: '2026-08-31T23:59:59Z' }] }))
        .toEqual({ time_zone: 'Europe/Lisbon', read_at: '2026-09-26T00:30:00Z', week: WEEK, days: { '2026-09-28': [], '2026-09-29': [] } });
      // Closed today, until a day it names; closed or out of service without one.
      const until = { closure_periods: [{ starts_at: '2026-09-20T00:00:00Z', ends_at: '2026-10-30T23:59:59Z' }], operational_status: { status: 'Closed' } };
      expect(Object.keys(hours(until)!.days!)).toEqual(['2026-09-26', '2026-09-27', '2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05']);
      expect(hours({ operational_status: { status: 'Closed' } })).toBeNull();
      expect(hours({ ...until, operational_status: { status: 'Out of service' } })).toBeNull();
    });

    it('tells nothing that the map leaves in doubt', () => {
      for (const more of [{ business_hours: [] }, { business_hours: null }, { business_hours: {} }, { business_hours: ['monday'] }, { business_hours: [span('feriado')] },
        { closure_periods: [null] }, { closure_periods: [{ starts_at: null, ends_at: null }] }, { country_code: null }, { country_code: 'US' }, { lng: null, country_code: 'ES' }, { lng: -16.6, country_code: 'ES' }]) {
        expect(hours(more), JSON.stringify(more)).toBeNull();
      }
      expect(hours({ business_hours: [span('monday'), span('tuesday', null, null)] })?.week).toEqual([DAY, null, [], [], [], [], []]);
      expect(hours({ point_type: 'locker', country_code: 'FR', lng: 2.3, business_hours: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day) => span(day, '00:00', '23:59')) }))
        .toMatchObject({ time_zone: 'Europe/Paris', week: Array(7).fill([['00:00', '24:00']]) });
    });
  });

  it('reads every scan of the return leg as the return under way until it is delivered, and a loss as an exception', () => {
    const result = parseVintedGo(fixture('returned'), RETURNED);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Return: At sorting center in Sampleville, FR' });
    expect(result.pickup_point).toBeUndefined();
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.delivery_tracking_number).toBeUndefined();
    expect(result.events!.map((event) => [event.provider_code, event.stage, event.location ?? null])).toEqual([
      ['return/in_transit', 'exception', 'Sampleville, FR'],
      ['return/return', 'exception', null],
      ['delivery/ready_for_pickup', 'ready_for_pickup', null],
      ['delivery/in_transit', 'in_transit', null],
      ['delivery/redirected', 'in_transit', null],
      ['dispose/lost', 'exception', null],
      ['delivery/redirected', 'in_transit', null],
      ['delivery/in_transit', 'in_transit', 'Sampleville, FR'],
      ['delivery/created', 'registered', null],
    ]);
    expect(result.events!.map((event) => event.return_state)).toEqual(['under_way', 'under_way', ...Array(7).fill(undefined)]);
    expect(JSON.stringify(result)).not.toMatch(/Example Lane|Sample Avenue|selected point|lost in transit\./);
    const home = fixture('returned');
    Object.assign(rows(home)[0]!, { group: 'returned', message: 'Return delivered' });
    const arrived = parseVintedGo(home, RETURNED);
    expect(arrived).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(arrived.events![0]).not.toHaveProperty('return_state');
  });

  it('reads every movement on the disposal leg as an exception, neither a return nor a parcel to collect', () => {
    for (const [group, message] of [['in_transit', 'At sorting center in Sampleville, FR'], ['in_transit', 'In transit to Sampleville, FR'],
      ['ready_for_pickup', 'Ready to collect at the locker']]) {
      const payload = fixture('ready');
      rows(payload).unshift({ ...rows(payload)[0], id: 9000000060, message, timestamp: '2026-09-30T08:00:00.000Z', group, state: 'dispose' });
      const result = parseVintedGo(payload, READY);
      expect(result, message).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: message });
      expect(result.events![0], message).toMatchObject({ provider_code: `dispose/${group}`, stage: 'exception' });
      expect(result.events![0]).not.toHaveProperty('return_state');
      expect(result.pickup_point).toBeUndefined();
    }
  });

  it('ends a return under way once Vinted disposes of the parcel', () => {
    const payload = fixture('returned');
    rows(payload).unshift({ ...rows(payload)[0], id: 9000000061, message: 'At sorting center in Sampleville, FR', timestamp: '2030-01-02T08:00:00.000Z', group: 'in_transit', state: 'dispose' });
    const events = withReturnStates(parseVintedGo(payload, RETURNED, Date.parse('2030-01-03T00:00:00Z'))).events!;
    expect(events.slice(0, 3).map((event) => [event.provider_code, event.stage, event.return_state])).toEqual([
      ['dispose/in_transit', 'exception', 'called_off'], ['return/in_transit', 'exception', 'under_way'], ['return/return', 'exception', 'under_way']]);
  });

  it('reads a town given with a space before its comma without it', () => {
    const payload = fixture('returned');
    const [first, ...rest] = rows(payload);
    const scan = { ...first, message: 'Return: At sorting center in Sampleville , FR' };
    const result = parseVintedGo({ ...payload, tracking_events: [scan, ...rest] }, RETURNED);
    expect(result.events?.[0]).toMatchObject({ description: scan.message, location: 'Sampleville, FR' });
  });

  it('reports the new tracking code a parcel left the network under, with the network its link names', () => {
    expect(parseVintedGo(fixture('handover'), HANDOVER)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Parcel left our network',
      delivery_tracking_number: '990000000001', delivery_carrier: 'mondial-relay' });
    const unlinked = fixture('handover');
    (rows(unlinked)[0]!.metadata as Record<string, unknown>).external_link = null;
    const result = parseVintedGo(unlinked, HANDOVER);
    expect(result.delivery_tracking_number).toBe('990000000001');
    expect(result.delivery_carrier).toBeUndefined();
  });

  it('hands a GLS parcel that leaves for Germany to GLS Germany under the same number', () => {
    const leaving = (message: string) => {
      const payload = fixture('handover');
      Object.assign(rows(payload)[0]!, { message, metadata: {} });
      return payload;
    };
    const germany = leaving('Parcel is on the way to Germany');
    expect(parseVintedGo(germany, '123456789011')).toMatchObject({ current_stage: 'in_transit', delivery_carrier: 'gls-de',
      delivery_tracking_number: '123456789011' });
    // The scan is read in English whatever the reader's language.
    expect(parseVintedGo(germany, '123456789011', Date.now(), 'fr')).toMatchObject({ delivery_carrier: 'gls-de' });
    // A Vinted Go number is not GLS's, and another country says nothing about who carries on there.
    expect(parseVintedGo(germany, HANDOVER)).not.toHaveProperty('delivery_carrier');
    expect(parseVintedGo(leaving('Parcel is on the way to Italy'), '123456789011')).not.toHaveProperty('delivery_carrier');
    // A new code the scan gives stands before the parcel's own number.
    expect(parseVintedGo(fixture('handover'), '123456789011')).toMatchObject({ delivery_tracking_number: '990000000001', delivery_carrier: 'mondial-relay' });
  });

  it('leaves milestones the map does not know to the wording rules and keeps them visible', () => {
    const payload = fixture('handover');
    rows(payload)[0] = { id: 9000000059, message: 'Parcel weighed', timestamp: '2026-09-29T08:00:00.000Z', metadata: {},
      banner_message: null, group_header: null, group: 'weighed', state: 'delivery' };
    const result = parseVintedGo(payload, HANDOVER);
    expect(result.events![0]).toEqual({ time: '2026-09-29T08:00:00Z', description: 'Parcel weighed', provider_code: 'delivery/weighed' });
    expect(result.status).toBe('unknown');
    expect(result.current_stage).toBeUndefined();
  });

  it('drops repeated scans, orders equal clocks as the reply does and rejects a changed reply', () => {
    expect(parseVintedGo(fixture('delivered'), DELIVERED).events).toHaveLength(8);
    const later = fixture('delivered');
    rows(later)[0]!.timestamp = '2026-09-24T15:02:11.100Z';
    expect(parseVintedGo(later, DELIVERED).events).toHaveLength(9);
    for (const change of [
      (payload: Record<string, unknown>) => { rows(payload)[2]!.timestamp = '2026-09-23 10:15'; },
      (payload: Record<string, unknown>) => { rows(payload)[2]!.message = ''; },
      (payload: Record<string, unknown>) => { rows(payload)[2]!.group = { name: 'ready_for_pickup' }; },
      (payload: Record<string, unknown>) => { payload.tracking_events = {}; },
    ]) {
      const payload = fixture('delivered');
      change(payload);
      expect(() => parseVintedGo(payload, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseVintedGo({ tracking_events: [], meta: {} }, DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
  });

  it('keeps an unknown number, an expired history and a missing route apart', async () => {
    const lookup = (response: Response) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number: DELIVERED });
    await expect(lookup(unknown())).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(reply('expired', 404))).rejects.toMatchObject({ kind: 'indeterminate', reason: 'history_expired' });
    await expect(lookup(new Response('Not found', { status: 404 }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(new Response(null, { status: 404, headers: { 'Content-Type': 'text/html' } }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(new Response('{"error_code":"unexpected"}', { status: 404, headers: { 'Content-Type': json } })))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(new Response(null, { status: 301, headers: { Location: 'https://example.invalid/' } }))).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s during retrieval and recognition', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('{}', { status, headers: { 'Retry-After': '120' } }));
      await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(DELIVERED)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('keeps blocked HTTP 200 pages and malformed replies apart from missing parcels', async () => {
    for (const [body, kind] of [['<html><title>Just a moment...</title></html>', 'challenge'], ['<html>Maintenance</html>', 'schema'], ['{"events":[]}', 'schema']]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
      await expect(carrier(fetcher).recognize!(DELIVERED)).rejects.toMatchObject({ kind });
    }
  });

  it('recognizes a known parcel and the unknown-number answer, and asks nothing for a number Vinted Go does not issue', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('delivered')).mockResolvedValueOnce(unknown());
    await expect(carrier(fetcher).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: '2026-09-24T15:02:10.100Z', finished: true });
    await expect(carrier(fetcher).recognize!(DELIVERED)).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).recognize!('1790000000000011')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
    // Vinted Go answers any old-looking number with an expired history, so that answer
    // never claims another carrier's sixteen digits.
    fetcher.mockResolvedValueOnce(reply('expired', 404));
    await expect(carrier(fetcher).recognize!(DELIVERED)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'history_expired' });
  });

  it('rejects numbers Vinted Go does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['1790000000000011', '179000000000001', '17900000000000104', '2790000000000018', 'VG90000000000010',
      'VGS900000000000', 'VGS900000000000001', 'VGT90000000000001', 'ABC1DE2FGHIJKLM', 'ABC1DE2FGHIJKLMNO',
      // Twelve digits whose GLS check digit fails, and GLS's eleven digits without it.
      '123456789012', '12345678901']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeVintedGoNumber('1790-0000-0000-0010')).toBe(DELIVERED);
  });

  it('sends a read that failed to reach Vinted Go once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply('ready'));
    await expect(carrier(fetcher).track({ number: READY }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith(VINTED_GO_ENDPOINT))).toHaveLength(2);
  });

  it('ends a hanging read inside the caller’s budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(carrier(fetcher).track({ number: DELIVERED }, { budgetMs: 20.5 })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('routes a parcel filed under Vinted Go to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('delivered'));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'vinted-go' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'vinted-go', source: 'vinted-go', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.every(([url]) => String(url) === `${VINTED_GO_ENDPOINT}${DELIVERED}`)).toBe(true);
  });
});

// The service's sentences as its replies word them in English, French, Spanish, Italian, Portuguese and Dutch, with
// invented places, points and codes. The Spanish and Dutch ready and redirected sentences end in a comma the
// adapter leaves out.
const SENTENCES: readonly (readonly [string, string, string, string, string, string])[] = [
  ['Shipment created', "Bordereau d'envoi créé", 'Envío creado', 'Spedizione creata', 'Envio criado', 'Zending aangemaakt'],
  ['Parcel was dropped off at the locker', 'Le colis a été déposé en consigne', 'Paquete dejado en la taquilla', 'Pacco inviato presso il locker',
    'Encomenda deixada em cacifo', 'Pakket is afgegeven bij locker'],
  ['Parcel was dropped off at the parcel shop', 'Le colis a été déposé en point relais', 'Paquete dejado en la tienda de paquetería',
    'Pacco inviato presso il negozio', 'Encomenda deixada em loja de encomendas', 'Pakket is afgegeven bij pakketwinkel'],
  ['At sorting center in Sampleville, FR', 'Colis arrivé au centre de tri: Sampleville, FR', 'En el centro de clasificación de Sampleville, FR',
    'Presso il centro di smistamento di Sampleville, FR', 'No centro de triagem: Sampleville, FR', 'In het sorteercentrum in Sampleville, FR'],
  ['In transit to Sampleville, FR', 'Le colis est en chemin vers Sampleville, FR', 'Paquete de camino a Sampleville, FR',
    'In transito verso il Sampleville, FR', 'Em trânsito para Sampleville, FR', 'Onderweg naar Sampleville, FR'],
  ['Sorted for delivery to pick-up point', 'Colis trié et préparé pour la livraison', 'Clasificado para entrega en punto de recogida',
    'Smistato per la consegna al punto di ritiro', 'A aguardar entrega no ponto de recolha', 'Gesorteerd voor levering aan afhaalpunt'],
  ['The parcel is on its way to the locker (Example Market)', 'Le colis est en chemin vers le/la consigne', 'Paquete de camino hacia la taquilla',
    'Il pacco è in viaggio verso il locker', 'A encomenda está a caminho de cacifo (Example Market)', 'Het pakket is onderweg naar locker'],
  ['The parcel is on its way to the parcel shop (Sample Bakery)', 'Le colis est en chemin vers le/la point relais',
    'Paquete de camino hacia la tienda de paquetería', 'Il pacco è in viaggio verso il negozio',
    'A encomenda está a caminho de loja de encomendas (Sample Bakery)', 'Het pakket is onderweg naar pakketwinkel'],
  ['The parcel is on its way to the disposal (Sample Depot)', 'Le colis est en chemin vers le/la non réclamé', 'Paquete de camino hacia disposal',
    'Il pacco è in viaggio verso il disposal', 'A encomenda está a caminho de descarte (Sample Depot)', 'Het pakket is onderweg naar niet-opgeëist punt'],
  ['Shipment was relabelled, new tracking code is SAMPLE0000000001', "L'envoi a été réétiqueté. Le nouveau code de suivi est SAMPLE0000000001",
    'Envío re-etiquetado. El nuevo código de seguimiento es SAMPLE0000000001',
    'La spedizione ha una nuova etichetta. Nuovo codice di tracciamento: SAMPLE0000000001',
    'O envio foi reetiquetado; o novo código de acompanhamento é SAMPLE0000000001', 'Zending is opnieuw gelabeld. Nieuwe trackingcode is SAMPLE0000000001'],
  ['Parcel redirected to the locker', 'Colis réacheminé vers consigne', 'Paquete redirigido a la taquilla,', 'Pacco reindirizzato al locker',
    'Encomenda redirecionada para cacifo', 'Pakket is doorgestuurd naar locker,'],
  ['Parcel redirected to the parcel shop', 'Colis réacheminé vers point relais', 'Paquete redirigido a la tienda de paquetería,',
    'Pacco reindirizzato al negozio', 'Encomenda redirecionada para loja de encomendas', 'Pakket is doorgestuurd naar pakketwinkel,'],
  ['Parcel is on the way to Italy', 'Le colis est en chemin vers Italy', 'Paquete de camino a Italy', 'Il pacco è in viaggio verso Italy',
    'A encomenda está a caminho de Italy', 'Pakket is onderweg naar Italy'],
  ['Ready to collect at the locker', 'Le colis est prêt à être retiré en consigne', 'Listo para recogida en la taquilla,',
    'Pronto per il ritiro presso il locker', 'Pronta para recolha: cacifo', 'Pakket is klaar om afgehaald te worden: locker,'],
  ['Ready to collect at the parcel shop', 'Le colis est prêt à être retiré en point relais', 'Listo para recogida en la tienda de paquetería,',
    'Pronto per il ritiro presso il negozio', 'Pronta para recolha: loja de encomendas', 'Pakket is klaar om afgehaald te worden: pakketwinkel,'],
  ['Parcel was collected by the recipient', 'Le colis a été retiré par le destinataire', 'El destinatario ha recogido el paquete',
    'Pacco ritirato dal destinatario', 'A encomenda foi recolhida pelo destinatário', 'Pakket is opgehaald door de ontvanger'],
  ['Delivered', 'Colis retiré par le destinataire', 'Entregado', 'Consegnato', 'Entregue', 'Afgeleverd'],
  ['Return: Parcel will be returned. Reason: pickup time has expired', "Retour: Le colis va être retourné. Motif : n'a pas été retiré à temps",
    'Devolución: Se realizará la devolución del paquete. Motivo: plazo de recogida finalizado',
    'Reso: Il pacco verrà restituito. Motivo: periodo per il ritiro scaduto', 'Devolução: A encomenda será devolvida. Motivo: prazo de recolha expirado',
    'Retour: Pakket wordt teruggestuurd. Reden: afhaaltijd is verstreken'],
  ['Return: At sorting center in Sampleville, FR', 'Retour: Colis arrivé au centre de tri: Sampleville, FR',
    'Devolución: En el centro de clasificación de Sampleville, FR', 'Reso: Presso il centro di smistamento di Sampleville, FR',
    'Devolução: No centro de triagem: Sampleville, FR', 'Retour: In het sorteercentrum in Sampleville, FR'],
  ['Return: Ready to collect at the locker', 'Retour: Le colis est prêt à être retiré en consigne', 'Devolución: Listo para recogida en la taquilla,',
    'Reso: Pronto per il ritiro presso il locker', 'Devolução: Pronta para recolha: cacifo', 'Retour: Pakket is klaar om afgehaald te worden: locker,'],
  ['Shipment was disposed', 'Le colis a été éliminé', 'Envío desechado', 'Spedizione smaltita', 'O envio foi eliminado', 'Het pakket is verwijderd'],
  ['Parcel lost', 'Colis perdu', 'Paquete perdido', 'Pacco smarrito', 'Encomenda perdida', 'Pakket kwijt'],
];

describe('Vinted Go in the reader\'s language', () => {
  const policy = sameInstantIdentityPolicy('vinted-go', { supportsScanMatching: true })!;
  const scan = (description: string, location = '', providerCode = 'delivery/in_transit') =>
    ({ stage: 'in_transit', description, location, providerCode });

  it.each(SENTENCES)('words "%s" as the service words it in each of its languages', (english, ...worded) => {
    VINTED_GO_LANGUAGES.forEach((language, index) => {
      const sentence = worded[index]!;
      expect(vintedGoWording(english, language)).toBe(sentence.replace(/,$/, ''));
      // The scan worded either way takes over the row stored the other way, at its instant.
      expect(policy.matches!(scan(english), scan(sentence))).toBe(true);
      expect(policy.matches!(scan(sentence), scan(english))).toBe(true);
    });
    expect(vintedGoWording(english, 'en')).toBe(english);
  });

  it('keeps a sentence the service words only in English, or not as the table holds it, in English', () => {
    for (const english of ['Shipment was created. Waiting for carrier to deliver to our network', 'The parcel is on its way to the hub (Sample Hub)',
      'Driver found the locker empty', 'Change: Parcel redirected to Colissimo', 'Return: Parcel lost again', 'At sorting center']) {
      for (const language of VINTED_GO_LANGUAGES) expect(vintedGoWording(english, language)).toBe(english);
    }
  });

  it('reads a reply in English and words its scans in the reader\'s language, with the same stages, places and point', () => {
    const english = parseVintedGo(fixture('returned'), RETURNED);
    const french = parseVintedGo(fixture('returned'), RETURNED, Date.now(), 'fr');
    expect(french.events!.map((event) => event.description)).toEqual([
      'Retour: Colis arrivé au centre de tri: Sampleville, FR',
      "Retour: Le colis va être retourné. Motif : n'a pas été retiré à temps",
      'Le colis est prêt à être retiré en consigne',
      'Le colis est en chemin vers le/la consigne',
      'Colis réacheminé vers consigne',
      'Colis perdu',
      'Change: Parcel redirected to Colissimo',
      'Colis arrivé au centre de tri: Sampleville, FR',
      "Bordereau d'envoi créé",
    ]);
    expect(french).toEqual({ ...english, last_status_text: 'Retour: Colis arrivé au centre de tri: Sampleville, FR',
      events: english.events!.map((event, index) => ({ ...event, description: french.events![index]!.description })) });
    // Most languages leave the point out of the scan that sends the parcel there; the point is read from English.
    expect(parseVintedGo(fixture('ready'), READY, Date.now(), 'es')).toMatchObject({ current_stage: 'ready_for_pickup',
      last_status_text: 'Listo para recogida en la tienda de paquetería', pickup_point: 'Sample Bakery\n2 Sample Road, Exampleville, PT' });
    expect(parseVintedGo(fixture('ready'), READY, Date.now(), 'pt').events![1]!.description)
      .toBe('A encomenda está a caminho de loja de encomendas (Sample Bakery)');
    expect(parseVintedGo(fixture('handover'), HANDOVER, Date.now(), 'nl'))
      .toMatchObject({ delivery_tracking_number: '990000000001', delivery_carrier: 'mondial-relay' });
    // A scan of a milestone the map does not know keeps its English, which the shared wording rules read.
    const payload = fixture('returned');
    const [first, ...rest] = rows(payload);
    const unmapped = parseVintedGo({ ...payload, tracking_events: [{ ...first, group: 'unheard_of' }, ...rest] }, RETURNED, Date.now(), 'fr');
    expect(unmapped.events![0]).not.toHaveProperty('stage');
    expect(unmapped.events![0]!.description).toBe('Return: At sorting center in Sampleville, FR');
    expect(unmapped.last_status_text).toBe('Return: At sorting center in Sampleville, FR');
    expect(unmapped.events![1]!.description).toBe("Retour: Le colis va être retourné. Motif : n'a pas été retiré à temps");
  });

  it('words the scans for a reader of French, Spanish, Italian, Portuguese or Dutch and in English for anyone else, asking in English', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('ready'));
    const tracker = carrier(fetcher);
    for (const [language, wording] of [['fr-FR', 'Le colis est prêt à être retiré en point relais'], ['es', 'Listo para recogida en la tienda de paquetería'],
      ['it_IT', 'Pronto per il ritiro presso il negozio'], ['pt-BR', 'Pronta para recolha: loja de encomendas'],
      ['NL', 'Pakket is klaar om afgehaald te worden: pakketwinkel'], ['de-DE', 'Ready to collect at the parcel shop'],
      ['en-GB', 'Ready to collect at the parcel shop'], [undefined, 'Ready to collect at the parcel shop'],
      ['french', 'Ready to collect at the parcel shop']] as const) {
      await expect(tracker.track({ number: READY, language })).resolves.toMatchObject({ last_status_text: wording, pickup_point: 'Sample Bakery\n2 Sample Road, Exampleville, PT' });
    }
    const asked = fetcher.mock.calls.filter(([url]) => String(url).startsWith(VINTED_GO_ENDPOINT));
    expect(asked.map(([, init]) => (init?.headers as Record<string, string>)['Accept-Language'])).toEqual(Array(9).fill('en'));
  });

  it('lets a scan worded in another language take over its row only for the same sentence, place, leg and milestone', () => {
    const stored = scan('At sorting center in Sampleville , FR', 'Sampleville , FR');
    expect(policy.matches!(scan('In het sorteercentrum in Sampleville, FR', 'Sampleville, FR'), stored)).toBe(true);
    expect(policy.matches!(scan('In het sorteercentrum in Otherville, FR', 'Otherville, FR'), stored)).toBe(false);
    expect(policy.matches!(scan('Retour: Colis arrivé au centre de tri: Sampleville, FR', 'Sampleville, FR', ''), { ...stored, providerCode: '' })).toBe(false);
    expect(policy.matches!(scan('Le colis est en chemin vers Sampleville, FR'), scan('In transit to Otherville, FR'))).toBe(false);
    expect(policy.matches!(scan('Le colis est prêt à être retiré en consigne', '', 'delivery/ready_for_pickup'),
      scan('Ready to collect at the parcel shop', '', 'delivery/ready_for_pickup'))).toBe(false);
    // French words the hand-over to another network and a trip to a town alike; the milestone tells them apart.
    expect(policy.matches!(scan('Le colis est en chemin vers Italy', '', 'delivery/left_our_network'), scan('Parcel is on the way to Italy', '', 'delivery/left_our_network'))).toBe(true);
    expect(policy.matches!(scan('Le colis est en chemin vers Italy', '', 'delivery/left_our_network'), scan('In transit to Italy'))).toBe(false);
    expect(policy.matches!(scan('Driver found the locker empty'), scan('Shipment was created. Waiting for carrier to deliver to our network'))).toBe(false);
  });
});

describe('Vinted Go status vocabulary', () => {
  it('records every code the map knows with the stage the adapter gives it', () => {
    for (const entry of statuses.entries) {
      const [state, group] = entry.code.split('/');
      const stage = 'stage' in entry ? entry.stage : undefined;
      expect(vintedGoStage(state!, group!)).toBe(stage);
      expect(statusMap.stage(entry.code, entry.wording.toLowerCase())).toBe(stage);
    }
    expect(statusMapAnswer({ carrier: 'vinted-go', providerCode: 'return/in_transit', description: 'Return: At sorting center in Sampleville, FR' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
    expect(statusMapAnswer({ carrier: 'vinted-go', providerCode: 'delivery/oversized', description: 'Parcel is oversized' }))
      .toMatchObject({ kind: 'intentional_gap' });
    expect(statusMap.stage('delivery/weighed', 'parcel weighed')).toBeUndefined();
    expect(statusMap.stage('delivery', 'delivered')).toBeUndefined();
  });
});
