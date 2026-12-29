import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { trackingLanguageStage } from '../../core/status/index.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { adapter, TOPYOU_API, TopyouTracker } from './adapter.js';
import { normalizeTopyouNumber, parseTopyou } from './parser.js';
import { isGofoRelay, isRelayed, statusMap, topyouStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'TYZRZ0000000001YQ';
const IN_TRANSIT = 'TYZRZ0000000002YQ';
const UNKNOWN = 'TYZRZ0000000009YQ';

type Row = Record<string, unknown>;
type Track = Row & { trackInfo: Row[] | null };
type Reply = Row & { data: Row & { tracks: Track[] } };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (name: string, change: (track: Track, reply: Reply) => void) => {
  const reply = fixture(name);
  change(reply.data.tracks[0]!, reply);
  return reply;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
// Each scan's instant, or its wall clock where it has none, with its code and stage.
const scans = (result: CarrierResult) => result.events!.map((event) => [event.time ?? event.local_time, event.provider_code, event.stage]);
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

it.each([
  ["Export customs clearance completed", "in_transit"],
  ["Awaiting international departure", "in_transit"],
  ["Departed country/region of origin", "in_transit"], ] as const)('maps the TopYou scan %s to %s', (wording, stage) => {
  const payload = changed('in-transit', (track) => {
    const row = track.trackInfo![0]!;
    track.trackInfo = [{ ...row, record: wording, status: '15' }];
  });
  expect(parseTopyou(payload, IN_TRANSIT).events?.[0]).toMatchObject({
    description: wording, stage, stage_source: 'carrier_map',
  });
});

describe('TopYou HTTP adapter', () => {
  it('posts the whole waybill in capitals to the tracker’s lookup once, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('in-transit')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new TopyouTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' tyzrz 0000-0000-02 yq ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'customs' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(TOPYOU_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(JSON.parse(String(init!.body))).toEqual({ ids: [IN_TRANSIT] });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'topyou', step: 'direct', outcome: 'ok' }));
  });

  it('lists the scans newest first, with TopYou’s offsets and the delivery carrier’s wall clocks', () => {
    const result = parseTopyou(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered, Package delivered by U.S. Postal Service to addressee', last_update: null,
      last_update_local: '2026-03-11T13:02:00', weight_kg: 0.65, destination_country: 'US', delivery_tracking_number: '00000000000000000001' });
    // TopYou's code names its own line, not the carrier that delivered.
    expect(result).not.toHaveProperty('delivery_carrier');
    // The repeated USPS acceptance is kept once.
    expect(scans(result)).toEqual([
      ['2026-03-11T13:02:00', '30', 'delivered'],
      ['2026-03-11T07:35:00', '15', 'out_for_delivery'],
      ['2026-03-11T04:20:00', '15', 'in_transit'],
      ['2026-03-09T18:05:00', '15', 'in_transit'],
      ['2026-03-06T10:48:09+08:00', '20', 'in_transit'],
      ['2026-03-05T19:02:31+08:00', '15', 'in_transit'],
      ['2026-03-05T01:30:00+08:00', '15', 'in_transit'],
      ['2026-03-04T06:12:44+08:00', '15', 'in_transit'],
      ['2026-03-02T21:40:05+08:00', '10', 'in_transit'],
      ['2026-03-02T09:15:20+08:00', '5', 'accepted'],
    ]);
    expect(result.events!.every((event) => !(event.time && event.local_time))).toBe(true);
    // TopYou's own scans name the destination country, even at the origin airport; the delivery carrier's keep their place.
    expect(result.events!.map((event) => event.location ?? null)).toEqual([...Array(3).fill('EXAMPLEVILLE, FL, US'),
      'SAMPLE CITY CA DISTRIBUTION CEN, US', ...Array(6).fill(null)]);
    // Wording loses the trailing space and the preposition whose country the tracker left empty.
    expect(result.events!.map((event) => event.description).slice(4, 6)).toEqual(['Departed from customs', 'Arrived at destination airport']);
  });

  it('reads the delivery carrier’s scans stated at a European offset on UTC wall clocks, and the hand-over to it as transit', () => {
    // GOFO dates its arrival at a French sorting centre 06:23:17+01:00; TopYou relays it as 05:23:17 "+01:00".
    const result = parseTopyou(fixture('relayed-europe'), 'TYZRZ0000000003YQ');
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', last_update: '2026-10-30T18:54:09Z',
      destination_country: 'FR', delivery_tracking_number: 'GFFR0000000000000001' });
    expect(scans(result).slice(0, 7)).toEqual([
      ['2026-10-30T18:54:09Z', '20', 'out_for_delivery'],
      ['2026-10-30T11:58:12Z', '20', 'in_transit'],
      ['2026-10-30T05:23:17Z', '20', 'in_transit'],
      ['2026-10-29T18:18:07Z', '20', 'in_transit'],
      // GOFO's first sorting scan, days before its delivery round.
      ['2026-10-28T18:41:08Z', '20', 'in_transit'],
      ['2026-10-28T16:28:50', '20', 'in_transit'],
      ['2026-10-26T21:26:40+08:00', '20', 'customs'],
    ]);
  });

  it('maps the wording of a line a post delivers, the warehouse’s outbound scan with the post’s number included', () => {
    const result = parseTopyou(fixture('post-line'), 'TYZRZ0000000004YQ');
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map',
      destination_country: 'AT', delivery_tracking_number: 'LM000000005CN' });
    expect(result.events!.map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['20', 'in_transit', 'carrier_map'],
      ...Array.from({ length: 7 }, () => ['15', 'in_transit', 'carrier_map']),
      ['10', 'in_transit', 'carrier_map'],
      ['5', 'accepted', 'carrier_map'],
      ['5', 'accepted', 'carrier_map'],
    ]);
    // The post's number after the outbound scan is the hand-off, not part of the wording shown.
    expect(result.events!.at(-3)!.description).toBe('Outbound in sorting center');
    const policy = sameInstantIdentityPolicy('topyou', { supportsScanMatching: true })!;
    const stored = { stage: 'in_transit', description: 'Outbound in sorting center , Lastmile Number:LM000000005CN', location: '', providerCode: '10' };
    expect(policy.matches!({ ...stored, description: 'Outbound in sorting center' }, stored)).toBe(true);
    expect(policy.matches!({ ...stored, description: 'Outbound in sorting center', providerCode: '15' }, stored)).toBe(false);
    expect(policy.matches!({ ...stored, description: 'Outbound in sorting center' }, { ...stored, description: 'Outbound in sorting center' })).toBe(false);
    expect(topyouStage('10', 'Outbound in sorting center, Lastmile Number:LM000000006CN')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // Without the transfer number, the post's number on the outbound scan is the hand-off; a destination by its
    // three-letter code is that country, whose post the hand-off asks.
    const named = parseTopyou(changed('post-line', (track) => { track.transferNo = null; track.dCountry = 'POL'; }), 'TYZRZ0000000004YQ');
    expect(named).toMatchObject({ destination_country: 'PL', delivery_tracking_number: 'LM000000005CN' });
    expect(deliveryHandoff('topyou', 'TYZRZ0000000004YQ', named)).toMatchObject({ carrier: 'poczta-polska', number: 'LM000000005CN', basis: 'destination' });
  });

  it('keeps a relayed scan’s place that is only a country, and leaves it out of TopYou’s own', () => {
    const relayed = changed('relayed-europe', (track) => {
      for (const row of track.trackInfo!) row.location = 'FR';
    });
    const places = new Map(parseTopyou(relayed, 'TYZRZ0000000003YQ').events!.map((event) => [event.time ?? event.local_time, event.location ?? null]));
    expect(places.get('2026-10-30T05:23:17Z')).toBe('FR');
    expect(places.get('2026-10-26T21:26:40+08:00')).toBeNull();
    // Nor does a country's name with its three-letter code, which only a relayed scan keeps.
    const named = changed('relayed-europe', (track) => {
      for (const row of track.trackInfo!) row.location = 'France,FRA';
    });
    const namedPlaces = new Map(parseTopyou(named, 'TYZRZ0000000003YQ').events!.map((event) => [event.time ?? event.local_time, event.location ?? null]));
    expect(namedPlaces.get('2026-10-30T05:23:17Z')).toBe('France,FRA');
    expect(namedPlaces.get('2026-10-26T21:26:40+08:00')).toBeNull();
    // Nor does a country's three-letter code alone.
    const coded = changed('relayed-europe', (track) => {
      for (const row of track.trackInfo!) row.location = 'PRT';
    });
    const codedPlaces = new Map(parseTopyou(coded, 'TYZRZ0000000003YQ').events!.map((event) => [event.time ?? event.local_time, event.location ?? null]));
    expect(codedPlaces.get('2026-10-30T05:23:17Z')).toBe('PRT');
    expect(codedPlaces.get('2026-10-26T21:26:40+08:00')).toBeNull();
  });

  it('keeps an airport beside its country on an origin scan', () => {
    const reply = changed('relayed-europe', track => {
      for (const row of track.trackInfo!) row.location = 'PVG,CN';
    });
    const track = reply.data.tracks[0]!;
    expect(parseTopyou(reply, String(track.trackNumber)).events!.find(event => event.time === '2026-10-26T21:26:40+08:00')?.location)
      .toBe('PVG,CN');
  });

  it('reads iMile’s scans it relays stated +08:00 on UTC wall clocks, and TopYou’s own on China’s', () => {
    // iMile dates its delivery round 07:19:36+01:00; TopYou relays it as 06:19:36 "+08:00".
    const relayed = changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push(
        { ...last, id: '900005', changeDate: '2026/04/17 18:00:00', location: null, record: 'Shipment arrived in the destination country', status: '20' },
        { ...last, id: '900006', changeDate: '2026/04/18 06:18:31', location: null, record: 'Delivery, Your order has assigned delivery drvier.', status: '20' },
        { ...last, id: '900007', changeDate: '2026/04/18 06:19:36', location: null, record: 'Delivery, Our delivery associate is out for delivery.', status: '20' },
      );
    });
    expect(scans(parseTopyou(relayed, IN_TRANSIT)).slice(0, 3)).toEqual([
      ['2026-04-18T06:19:36Z', '20', 'out_for_delivery'],
      ['2026-04-18T06:18:31Z', '20', 'in_transit'],
      ['2026-04-17T18:00:00+08:00', '20', 'in_transit'],
    ]);
  });

  it('takes the depot iMile’s sentence names for a relayed scan without a place, and no depot’s code', () => {
    const placed = (record: string, location: string | null = null) => parseTopyou(changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push({ ...last, id: '900010', changeDate: '2026/04/18 06:18:31', location, record, status: '20' });
    }), IN_TRANSIT).events![0]!.location;
    expect(placed('Delivery, Your order has arrived at Exampletown01')).toBe('Exampletown01');
    expect(placed('In Transit, Your order has been shipped from iMile Exampletown DC Center.')).toBe('iMile Exampletown DC Center');
    expect(placed('Received, 【iMile Exampletown DC Center】Your order has been received.')).toBe('iMile Exampletown DC Center');
    expect(placed('Delivery, Your order has arrived at Exampletown01', 'Example City')).toBe('Example City');
    for (const none of ['Delivery, Your order has arrived at DEU D', 'Delivery, Your order has assigned delivery driver.']) expect(placed(none)).toBeUndefined();
  });

  it('reads its "undeliverable and will be destroyed" beside iMile’s unfinished round as that round, on China’s clock', () => {
    const relayed = (reason: string) => parseTopyou(changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      const row = (id: string, changeDate: string, record: string, status: string) => ({ ...last, id, changeDate, location: null, record, status });
      track.trackInfo!.push(row('900010', '2026/04/18 12:10:20', `Delivery, ${reason}`, '20'),
        row('900011', '2026/04/18 20:10:20', 'Shipment is undeliverable and will be destroyed', '35'),
        row('900012', '2026/04/19 05:20:00', 'Delivery, Delivery attempt finished,return to Local logistics company warehouse.', '20'));
    }), IN_TRANSIT);
    const result = relayed('Route not completed');
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Back at the delivery station.' });
    const unfinished = result.events!.find((event) => event.provider_code === '35')!;
    expect(unfinished).toEqual({ time: '2026-04-18T20:10:20+08:00', description: 'Delivery round not completed',
      original_description: 'Shipment is undeliverable and will be destroyed', provider_code: '35', stage: 'in_transit', stage_source: 'carrier_map' });
    const relay = result.events!.find((event) => event.description === 'Delivery, Route not completed')!;
    expect(relay.stage).toBe('in_transit');
    expect(Date.parse(unfinished.time!)).toBe(Date.parse(relay.time!));
    const end = result.events![0]!;
    expect(end).toMatchObject({ description: 'Back at the delivery station.', stage: 'in_transit', provider_code: '20' });
    // Each takes over its row stored in the tracker's words, and no other.
    const policy = sameInstantIdentityPolicy('topyou', { supportsScanMatching: true })!;
    const scan = (event: CarrierEvent, description: string, stage: string) => ({ providerCode: event.provider_code!, stage, description, location: '' });
    const incoming = scan(unfinished, unfinished.description!, 'in_transit');
    expect(policy.matches!(incoming, scan(unfinished, unfinished.original_description!, 'exception'))).toBe(true);
    expect(policy.matches!(incoming, scan(relay, relay.description!, 'failed_attempt'))).toBe(false);
    expect(policy.matches!(scan(end, end.description!, 'in_transit'), scan(end, end.original_description!, 'failed_attempt'))).toBe(true);
    expect(policy.matches!(scan(end, end.description!, 'in_transit'), scan(relay, relay.description!, 'failed_attempt'))).toBe(false);
    // After a door that was tried, the end is that attempt told again.
    const tried = relayed('User not at home');
    expect(tried).toMatchObject({ current_stage: 'failed_attempt' });
    expect(tried.events![0]).toMatchObject({ stage: 'failed_attempt', stage_source: 'none',
      description: 'Delivery, Delivery attempt finished,return to Local logistics company warehouse.' });
  });

  it('reads CTT Express’s label and sentence it relays stated +08:00 on a UTC wall clock', () => {
    // CTT Express dates its "Enviado" 01:15:20.487Z; TopYou relays it as 01:15:20 "+08:00".
    const relayed = changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push(
        { ...last, id: '900008', changeDate: '2026/04/18 01:15:20', location: null, record: 'Enviado, Tu envío está en camino', status: '15' },
        { ...last, id: '900009', changeDate: '2026/04/18 07:02:57', timeZone: '+00:00', location: null, record: 'En reparto, Tu envío se entregará hoy', status: '20' });
    });
    expect(scans(parseTopyou(relayed, IN_TRANSIT)).slice(0, 2)).toEqual([
      ['2026-04-18T07:02:57Z', '20', 'out_for_delivery'],
      ['2026-04-18T01:15:20Z', '15', 'in_transit'],
    ]);
  });

  it('reads CTT Express’s refused parcel and its way back by CTT’s labels, on a UTC wall clock', () => {
    const rows: Array<[string, string]> = [
      ['2026/04/18 07:02:57', 'En reparto, Tu envío se entregará hoy'],
      ['2026/04/18 10:41:09', 'Incidencia en el reparto, No pudimos contactar contigo'],
      ['2026/04/18 15:30:44', 'Almacenado temporalmente, Has rechazado el envío'],
      ['2026/04/21 06:12:31', 'Almacenado temporalmente'],
      ['2026/04/21 11:05:16', 'En devolución, Tu envío está en camino a la dirección del remitente'],
    ];
    const relayed = (more: Array<[string, string]> = [], status?: number) => parseTopyou(changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push(...[...rows, ...more].map(([changeDate, record], index) => ({ ...last, id: `90006${index}`, changeDate, location: null, record, status: '20' })));
      if (status) track.status = status;
    }), IN_TRANSIT);
    expect(relayed()).toMatchObject({ current_stage: 'exception', current_stage_source: 'carrier_map', last_update: '2026-04-21T11:05:16Z' });
    expect(scans(relayed()).slice(0, 5)).toEqual([
      ['2026-04-21T11:05:16Z', '20', 'exception'],
      ['2026-04-21T06:12:31Z', '20', 'exception'],
      ['2026-04-18T15:30:44Z', '20', 'exception'],
      ['2026-04-18T10:41:09Z', '20', 'failed_attempt'],
      ['2026-04-18T07:02:57Z', '20', 'out_for_delivery'],
    ]);
    // A movement after it is the return's, and a delivery the sender's, whether a scan or TopYou's summary says so.
    const moving = relayed([['2026/04/22 09:00:00', 'Enviado, Tu envío está en camino']]);
    expect(moving.events![0]).toMatchObject({ stage: 'exception', return_state: 'under_way' });
    const ended = relayed([['2026/04/24 09:00:00', 'Entregado, Tu envío ha sido entregado']], 30);
    expect(ended).toMatchObject({ current_stage: 'returned' });
    expect(ended).not.toHaveProperty('delivered_at');
    expect(relayed([['2026/04/24 09:00:00', 'Devuelto a remitente']])).toMatchObject({ current_stage: 'returned' });
  });

  it('reads Cainiao’s label and sentence it relays stated +08:00 on a UTC wall clock', () => {
    // Cainiao dates its departure from the sorting centre 22:40:11Z; TopYou relays it as 22:40:11 "+08:00".
    const rows: Array<[string, string]> = [
      ['2026/04/17 12:03:20', 'Sorting Center Inbound, Your shipment has arrived at sorting center'],
      ['2026/04/17 22:40:11', 'Sorting Center Outbound, Your shipment has been processed at sorting center and ready for shipping'],
      ['2026/04/18 05:10:32', 'Accepted by Last Mile, Your shipment has been accepted by delivery carrier'],
      ['2026/04/18 07:01:18', 'Out for Delivery, Your shipment is out for delivery'],
      ['2026/04/18 16:20:27', 'Delivery Attempt Failure, Your shipment delivery attempt failed [Recipient not at home]'],
    ];
    const relayed = changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push(...rows.map(([changeDate, record], index) => ({ ...last, id: `90007${index}`, changeDate, location: null, record, status: '20' })));
    });
    expect(scans(parseTopyou(relayed, IN_TRANSIT)).slice(0, 5)).toEqual([
      ['2026-04-18T16:20:27Z', '20', 'failed_attempt'],
      ['2026-04-18T07:01:18Z', '20', 'out_for_delivery'],
      ['2026-04-18T05:10:32Z', '20', 'in_transit'],
      ['2026-04-17T22:40:11Z', '20', 'in_transit'],
      ['2026-04-17T12:03:20Z', '20', 'in_transit'],
    ]);
  });

  it('reads GOFO’s scans it relays stated +08:00 on UTC wall clocks, and its own first-mile sorting scans on China’s', () => {
    // GOFO dates its arrival in the recipient's region 04:47:57Z; TopYou relays it as 04:47:57 "+08:00".
    const relayed = changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push(...[
        ['2026/04/17 18:00:00', 'Shipment is out for delivery'],
        ['2026/04/17 21:10:05', 'Arrived at GOFO Regional Destination Facility'],
        ['2026/04/17 23:30:20', 'Departed from the sorting center'],
        ['2026/04/18 01:26:59', 'Arrived at the local depot'],
        ['2026/04/18 04:07:37', 'Departed from the local depot'],
        ['2026/04/18 04:47:57', 'Arrived in your region'],
        ['2026/04/18 05:21:41', 'Preparing for delivery'],
        ['2026/04/18 06:02:10', 'The driver is out for delivery'],
      ].map(([changeDate, record], index) => ({ ...last, id: `90003${index}`, changeDate, location: null, record, status: '20' })));
    });
    expect(scans(parseTopyou(relayed, IN_TRANSIT)).slice(0, 8)).toEqual([
      ['2026-04-18T06:02:10Z', '20', 'out_for_delivery'],
      ['2026-04-18T05:21:41Z', '20', 'in_transit'],
      ['2026-04-18T04:47:57Z', '20', 'in_transit'],
      ['2026-04-18T04:07:37Z', '20', 'in_transit'],
      ['2026-04-18T01:26:59Z', '20', 'in_transit'],
      ['2026-04-17T23:30:20Z', '20', 'in_transit'],
      ['2026-04-17T21:10:05Z', '20', 'in_transit'],
      // TopYou's own hand-over to GOFO is on the same UTC wall clock.
      ['2026-04-17T18:00:00Z', '20', 'in_transit'],
    ]);
    // It is shown as the hand-over it is, and takes over a row stored in TopYou's words.
    const handedOver = parseTopyou(relayed, IN_TRANSIT).events![7]!;
    expect(handedOver).toMatchObject({ description: 'Handed over to the delivery carrier', original_description: 'Shipment is out for delivery' });
    const incoming = { providerCode: '20', stage: 'in_transit', description: handedOver.description!, location: '' };
    const policy = sameInstantIdentityPolicy('topyou', { supportsScanMatching: true });
    expect(policy?.matches?.(incoming, { ...incoming, description: 'Shipment is out for delivery' })).toBe(true);
    expect(policy?.matches?.(incoming, { ...incoming, description: 'The driver is out for delivery' })).toBe(false);
    expect(trackingLanguageStage(handedOver.description!)).toBe('in_transit');
    // TopYou's own sorting scans at the first mile are not GOFO's.
    expect(['Arrived at the first mile sorting center', 'Departed from the first mile sorting center', 'Inbound in sorting center',
      'Outbound in sorting center', 'Shipment is out for delivery', 'Arrived at the local depot today'].some(isGofoRelay)).toBe(false);
    expect(['Arrived at sorting center', 'Package departed from sorting center', 'The package left sorting center', ' preparing for delivery ',
      'ARRIVED IN YOUR REGION', 'Your package has been back to the sorting center, type: Incorrect address. Please check the email sent by GOFO'].every(isGofoRelay)).toBe(true);
  });

  it('reads SpeedX’s scans it relays stated +08:00 on a UTC wall clock, told by the town and its ZIP code', () => {
    const rows: Array<[string, string, string]> = [
      ['2026/04/18 01:10:20', 'Processing at Origin Facility', 'Exampletown, OH 43001'],
      ['2026/04/18 05:40:30', 'In transit to destination facility', 'Exampletown, OH 43001-1234'],
      ['2026/04/18 09:15:00', 'Parcel in transit', 'United States,USA'],
    ];
    const relayed = changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push(...rows.map(([changeDate, record, location], index) => ({ ...last, id: `90007${index}`, changeDate, location, record, status: '15' })));
    });
    expect(parseTopyou(relayed, IN_TRANSIT).events!.slice(0, 3)
      .map(({ time, location, stage }) => [time, location, stage]))
      .toEqual([['2026-04-18T09:15:00+08:00', undefined, 'in_transit'], ['2026-04-18T05:40:30Z', 'Exampletown, OH 43001-1234', 'in_transit'],
        ['2026-04-18T01:10:20Z', 'Exampletown, OH 43001', 'in_transit']]);
    for (const [, description] of rows.slice(0, 2)) {
      expect(statusMapAnswer({ carrier: 'topyou', providerCode: '15', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it('reads the scans it relays from DHL, La Poste, GOFO Italy and Landmark Global stated +08:00 on UTC wall clocks', () => {
    // DHL dates its loading 08:47:46+01:00; TopYou relays it as 07:47:00 "+08:00", eight hours before.
    const rows: Array<[string, string]> = [
      ['2026/04/17 23:09:00', 'The shipment arrived in the region of recipient and will be transported to the delivery base in the next step.'],
      ['2026/04/18 02:10:50', 'Votre envoi est sur son site de distribution. Nous le préparons pour le mettre en livraison.'],
      ['2026/04/18 03:34:27', 'In transit'],
      ['2026/04/18 07:47:00', 'The shipment has been loaded onto the delivery vehicle. Delivery is expected to take place today.'],
      ['2026/04/18 08:05:12', 'Courier is out for delivery'],
      ['2026/04/18 08:56:08', 'Out for delivery (On the way)'],
      ['2026/04/18 14:35:33', 'Delivery failed, type: Recipient absent or address unreachable. We will redeliver as soon as possible.'],
      ['2026/04/18 14:43:00', 'Shipment ready for collection from PACKSTATION.'],
      ['2026/04/18 15:02:00', 'Delivery not possible. Forwarding in postal retail outlet'],
      ['2026/04/18 15:24:00', 'Ready for pickup next business day'],
      ['2026/04/18 15:48:33', 'Delivered by Hand to Recipient.'],
      ['2026/04/19 09:04:01', 'Delivered .'],
    ];
    const relayed = changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push(...rows.map(([changeDate, record], index) => ({ ...last, id: `90006${index}`, changeDate, location: null, record, status: '20' })));
    });
    expect(parseTopyou(relayed, IN_TRANSIT).events!.slice(0, rows.length).map(({ time, description }) => [time, description])).toEqual(
      rows.map(([clock, record]) => [`${clock.replace(/\//g, '-').replace(' ', 'T')}Z`, record]).reverse());
    // TopYou's own scans start "Shipment", without an article.
    expect(['Shipment arrived in the destination country', 'Shipment completed the customs clearance process at destination',
      'Parcel in transit', 'Parcel Data Received', 'Signed for'].some(isRelayed)).toBe(false);
    // DHL's headlines and its sentences about the recipient name no shipment first.
    expect(['Available for pickup shortly', 'Arrived and ready for pickup soon', 'The recipient was not present. The recipient has been notified.',
      'Delivery not possible. Pickup information will follow by mail', 'The international shipment has been processed in the export parcel center',
      'Unfortunately delivery of the shipment was not possible. The shipment is returned to the sender.'].every(isRelayed)).toBe(true);
    expect(['The customs clearance process for import into the destination country/region has been completed.',
      'Der Zollabfertigungsprozess für den Import ins Zielland/Zielgebiet wurde abgeschlossen.'].every(isRelayed)).toBe(true);
    // PostNL's and PostNord's scans in English are the delivery carrier's too.
    expect(['The item is pre-advised to PostNL', 'Consignment received at the PostNL Acceptance Centre', 'Item is nested to commercial bag',
      'The parcel has arrived at Sample Butik.'].every(isRelayed)).toBe(true);
    // The delivery comes without an offset at times, on a UTC wall clock all the same, at its country.
    const delivered = changed('in-transit', (track) => {
      track.status = 30;
      track.trackInfo!.push({ ...track.trackInfo!.at(-1)!, id: '900070', changeDate: '2026/04/19 11:11:00', timeZone: null, location: 'Germany,DEU',
        record: 'Delivered .', status: '30' });
    });
    expect(parseTopyou(delivered, IN_TRANSIT)).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-04-19T11:11:00Z' });
    expect(parseTopyou(delivered, IN_TRANSIT).events![0]).not.toHaveProperty('local_time');
  });

  it('stages a sentence of DHL\'s as DHL\'s own list does, but for its announcement and its acceptance', () => {
    const stage = (wording: string, code = '15') => topyouStage(code, wording)?.stage;
    for (const [wording, expected] of [
      ['Your shipment could unfortunately not be delivered today due to unexpected circumstances such as illness, accident, or overtime. A new delivery attempt will be made on the next business day.', 'in_transit'],
      ['The shipment was misrouted and could not be delivered. The shipment will be readdressed and forwarded to the recipient.', 'in_transit'],
      ['The recipient could not be found at the address on the shipment.', 'failed_attempt'],
      ['The recipient of the shipment is unknown. The shipment will be stored.', 'exception'],
      ['Unfortunately delivery of the shipment was not possible. The shipment is returned to the sender.', 'exception'],
      ['Die Sendung liegt zur Abholung in einem ParcelShop/in der Postfiliale bereit.', 'ready_for_pickup'],
      ['Der Empfänger konnte unter der Adresse auf der Sendung nicht gefunden werden.', 'failed_attempt'],
      ['Leider war eine Zustellung der Sendung nicht möglich. Die Sendung geht zurück zum Absender.', 'exception'],
      ['Due to a surcharge, the shipment could not be delivered and is being stored.', 'customs'],
      ['Lagerfrist überschritten', 'exception'],
      ['This shipment will be handed over the local Customs Office. The consignee will be notified.', 'customs'],
      ['Pickup from Packstation / DeinFach locker', 'delivered'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'dhl', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage: expected });
      expect(stage(wording), wording).toBe(expected);
    }
    // TopYou relays them after the flight.
    expect(stage('Die Sendung wurde von DHL abgeholt.')).toBe('in_transit');
    expect(stage('Die Sendung wurde vom Absender zur Abholung durch DHL bereitgestellt.')).toBe('in_transit');
    // A wording DHL's list shares with TopYou's own scans is TopYou's.
    expect(stage('Inbound in sorting center')).toBe('accepted');
    // TopYou's code for the end of the journey stands over a sentence, and another carrier's sentence is not DHL's.
    expect(stage('The recipient could not be found at the address on the shipment.', '30')).toBe('delivered');
    expect(stage('Your shipment delivery attempt failed [Recipient address unknown/incorrect]')).toBe('failed_attempt');
  });

  it('reads its own end of the clearance on China’s clock when it comes without an offset', () => {
    // Read on the destination's clock, it came after the hand-over TopYou scans next.
    const cleared = changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push(
        { ...last, id: '900008', changeDate: '2026/04/17 09:34:05', timeZone: null, location: null, record: 'Shipment completed the customs clearance process at destination', status: '20' },
        { ...last, id: '900009', changeDate: '2026/04/17 15:33:16', location: null, record: 'Shipment is out for delivery', status: '20' },
      );
    });
    expect(scans(parseTopyou(cleared, IN_TRANSIT)).slice(0, 2)).toEqual([
      ['2026-04-17T15:33:16Z', '20', 'in_transit'],
      ['2026-04-17T09:34:05+08:00', '20', 'in_transit'],
    ]);
    expect(parseTopyou(cleared, IN_TRANSIT).events![1]).toMatchObject({ local_time: '2026-04-17T09:34:05', time_zone: 'Asia/Shanghai',
      time_zone_basis: 'carrier' });
    // So is its airline's arrival in the destination: 17TRACK's copy has the instant of its digits on China's clock.
    const landed = changed('in-transit', (track) => {
      track.trackInfo!.push({ ...track.trackInfo!.at(-1)!, id: '900011', changeDate: '2026/04/18 05:20:00', timeZone: null, location: null,
        record: 'Airline arrived at destination country', status: '15' });
    });
    expect(parseTopyou(landed, IN_TRANSIT).events![0]).toMatchObject({ time: '2026-04-18T05:20:00+08:00', time_zone: 'Asia/Shanghai' });
    // And its post line's legs and clearances: read on the destination's clock, the arrival came after the lookup that found it.
    const posted = changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push(...['Airline arrived at transit country or district.', 'Airline departed from transit or district country.',
        'Export clearance success', 'Arrive at destination country', 'Import clearance success'].map((record, index) =>
        ({ ...last, id: `90002${index}`, changeDate: `2026/04/${18 + index} 10:41:38`, timeZone: null, location: null, record, status: '15' })));
    });
    // The import clearance read on Oslo's clock came seven hours after 17TRACK's copy.
    expect(scans(parseTopyou(posted, IN_TRANSIT)).slice(0, 5).map(([time]) => time)).toEqual(['2026-04-22T10:41:38+08:00',
      '2026-04-21T10:41:38+08:00', '2026-04-20T10:41:38+08:00', '2026-04-19T10:41:38+08:00', '2026-04-18T10:41:38+08:00']);
    expect(parseTopyou(posted, IN_TRANSIT).events!.slice(0, 5).every((event) => event.time_zone === 'Asia/Shanghai'
      && event.time_zone_basis === 'carrier')).toBe(true);
    // And its arrival in the destination country and the cargo terminal's notice: read on Germany's clock, each came after the lookup that found it.
    const arrived = changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push(...['Arrived in destination country/region', 'The destination port cargo terminal notifies the delivery'].map((record, index) =>
        ({ ...last, id: `90003${index}`, changeDate: `2026/04/${18 + index} 07:23:31`, timeZone: null, location: null, record, status: '20' })));
    });
    expect(parseTopyou(arrived, IN_TRANSIT).events!.slice(0, 2)).toMatchObject([
      { time: '2026-04-19T07:23:31+08:00', local_time: '2026-04-19T07:23:31', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier', stage: 'in_transit' },
      { time: '2026-04-18T07:23:31+08:00', local_time: '2026-04-18T07:23:31', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier', stage: 'in_transit' },
    ]);
    // And its clearance warehouse and cargo handling lines into Germany: read on Germany's clock, each came after Ship24's copy was found.
    const handled = changed('in-transit', (track) => {
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push(...['Import customs clearance and customs release', 'Customs clearance warehouse entry',
        'Cargo handling completed, awaiting final delivery', 'Customs clearance warehouse outbound'].map((record, index) =>
        ({ ...last, id: `90005${index}`, changeDate: `2026/04/${18 + index} 06:47:48`, timeZone: null, location: null, record, status: '20' })));
    });
    expect(parseTopyou(handled, IN_TRANSIT).events!.slice(0, 4).map(({ time, time_zone, stage }) => [time, time_zone, stage])).toEqual(
      [21, 20, 19, 18].map((day) => [`2026-04-${day}T06:47:48+08:00`, 'Asia/Shanghai', 'in_transit']));
    // And its "Parcel in transit" two days after the scan before it: read on Israel's clock, it came after the lookup that found it.
    const waited = changed('in-transit', (track) => {
      track.trackInfo!.push({ ...track.trackInfo!.at(-1)!, id: '900040', changeDate: '2026/04/20 06:04:07', timeZone: null, location: null,
        record: 'Parcel in transit', status: '20' });
    });
    expect(parseTopyou(waited, IN_TRANSIT).events![0]).toMatchObject({ time: '2026-04-20T06:04:07+08:00', local_time: '2026-04-20T06:04:07',
      time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier', stage: 'in_transit' });
    // The delivery carrier's scans without an offset keep their wall clock.
    const relayed = changed('in-transit', (track) => {
      track.trackInfo!.push({ ...track.trackInfo!.at(-1)!, id: '900010', changeDate: '2026/04/18 08:00:00', timeZone: null, record: 'Arrived at USPS Regional Facility', status: '15' });
    });
    expect(parseTopyou(relayed, IN_TRANSIT).events![0]).toMatchObject({ local_time: '2026-04-18T08:00:00' });
  });

  it('reads a newest-first reply the same, and dates a delivery TopYou scans itself', () => {
    const newestFirst = changed('delivered', (track) => { track.trackInfo!.reverse(); });
    expect(parseTopyou(newestFirst, DELIVERED)).toEqual(parseTopyou(fixture('delivered'), DELIVERED));
    const own = changed('in-transit', (track) => {
      track.status = 30;
      track.trackInfo!.push({ ...track.trackInfo!.at(-1)!, changeDate: '2026/04/20 15:00:00', record: 'Signed for ', status: '30', location: null });
    });
    expect(parseTopyou(own, IN_TRANSIT)).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-04-20T15:00:00+08:00',
      last_update: '2026-04-20T15:00:00+08:00' });
    // Its row for the delivery carrier's delivery states +08:00 on a UTC wall clock.
    const written = changed('in-transit', (track) => {
      track.status = 30;
      track.trackInfo!.push({ ...track.trackInfo!.at(-1)!, changeDate: '2026/04/20 15:00:00', record: 'Shipment delivered to customer', status: '30', location: null });
    });
    expect(parseTopyou(written, IN_TRANSIT)).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-04-20T15:00:00Z' });
  });

  it('holds back a hand-over and a delivery its timer wrote an hour apart, and the summary that repeats them', () => {
    const ended = (rows: [time: string, record: string, status: string][]) => parseTopyou(changed('in-transit', (track) => {
      track.status = 30;
      const last = track.trackInfo!.at(-1)!;
      track.trackInfo!.push(...rows.map(([changeDate, record, status], index) => ({ ...last, id: `90006${index}`, changeDate, record, status, location: null })));
    }), IN_TRANSIT);
    const handedOver = ['2026/04/20 13:27:41', 'Shipment is out for delivery', '20'] as [string, string, string];
    const timed = ended([handedOver, ['2026/04/20 14:27:41', 'Shipment delivered to customer', '30']]);
    expect(timed).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_update: '2026-04-17T08:14:02+08:00',
      written_ahead: ['2026-04-20T14:27:41Z', '2026-04-20T13:27:41Z'],
      planned_events: [{ time: '2026-04-20T13:27:41Z', stage: 'in_transit' }, { time: '2026-04-20T14:27:41Z', stage: 'delivered' }] });
    expect(timed).not.toHaveProperty('delivered_at');
    // The delivery carrier's own delivery beside them stands.
    expect(ended([['2026/04/20 04:51:09', 'Delivered .', '30'], handedOver, ['2026/04/20 14:27:41', 'Shipment delivered to customer', '30']]))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-04-20T04:51:09Z' });
    // Another gap, or the delivery carrier's scan between them, is a delivery that carrier scanned.
    expect(ended([handedOver, ['2026/04/20 14:27:42', 'Shipment delivered to customer', '30']])).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-04-20T14:27:42Z' });
    expect(ended([handedOver, ['2026/04/20 13:58:12', 'Delivery, Our delivery associate is out for delivery.', '20'], ['2026/04/20 14:27:41', 'Shipment delivered to customer', '30']]))
      .toMatchObject({ current_stage: 'delivered', delivered_at: '2026-04-20T14:27:41Z' });
  });

  it('stages customs by its code and lets the summary settle a return', () => {
    const result = parseTopyou(fixture('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_update: '2026-04-17T08:14:02+08:00',
      weight_kg: 1.2, destination_country: 'GB' });
    expect(result).not.toHaveProperty('delivery_tracking_number');
    // A place that is a country only is left out of TopYou's scans.
    expect(result.events!.every((event) => !event.location)).toBe(true);
    expect(parseTopyou(changed('in-transit', (track) => { track.status = 40; }), IN_TRANSIT))
      .toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map' });
    // A destination the reply names in words that are no country is kept as its name.
    expect(parseTopyou(changed('in-transit', (track) => { track.dCountry = 'Sample Isles'; }), IN_TRANSIT))
      .toMatchObject({ destination_country_name: 'Sample Isles' });
  });

  it('reads the tracker’s own "not found", an announced order and an order without tracking as such', () => {
    expect(() => parseTopyou(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTopyou(changed('not-found', (track) => { track.trackInfo = []; }), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTopyou(fixture('announced'), IN_TRANSIT)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parseTopyou(changed('in-transit', (track) => { track.success = 'false'; }), IN_TRANSIT))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: undefined }));
  });

  it('does not take a reply for another number, a failed lookup or a changed reply for a parcel', () => {
    const indeterminate = expect.objectContaining({ kind: 'indeterminate' });
    const schema = expect.objectContaining({ kind: 'schema' });
    expect(() => parseTopyou(fixture('delivered'), IN_TRANSIT)).toThrow(indeterminate);
    expect(() => parseTopyou(changed('delivered', (_track, body) => { body.success = false; }), DELIVERED)).toThrow(indeterminate);
    expect(() => parseTopyou(changed('delivered', (_track, body) => { body.data.success = 'false'; }), DELIVERED)).toThrow(indeterminate);
    expect(() => parseTopyou(changed('delivered', (_track, body) => { body.data.tracks = []; }), DELIVERED)).toThrow(schema);
    expect(() => parseTopyou({ data: null }, DELIVERED)).toThrow(schema);
    for (const change of [
      (track: Track) => { track.trackInfo = 'scans' as never; },
      (track: Track) => { track.trackInfo![0]!.changeDate = '2026-03-02 09:15:20'; },
      (track: Track) => { track.trackInfo![0]!.changeDate = '2026/02/30 09:15:20'; },
      (track: Track) => { track.trackInfo![0]!.changeDate = '2026/03/02 24:00:00'; },
      (track: Track) => { track.trackInfo![0]!.timeZone = 'Asia/Shanghai'; },
      (track: Track) => { track.trackInfo![0]!.record = ' '; },
      (track: Track) => { track.trackInfo![0]!.location = 7; },
      (track: Track) => { track.trackInfo = Array(501).fill(track.trackInfo![0]); },
    ]) {
      expect(() => parseTopyou(changed('delivered', change), DELIVERED)).toThrow(schema);
    }
  });

  it('reads a browser check as a challenge and other pages as a changed reply', async () => {
    const lookup = (body: string, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init)))
      .track({ number: DELIVERED });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>TopYou</title></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://track.szty56.com/' } })).rejects.toMatchObject({ kind: 'transport' });
  });

  it.each([[429, 'rate_limited'], [500, 'indeterminate'], [502, 'indeterminate']] as const)(
    'preserves HTTP %s as %s during retrieval and recognition', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: IN_TRANSIT })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(IN_TRANSIT)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('recognizes a known waybill and the unknown-number answer, and asks nothing for a number TopYou does not issue', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('in-transit')))
      .mockResolvedValueOnce(reply(fixture('not-found')));
    await expect(carrier(fetcher).recognize!(IN_TRANSIT)).resolves.toEqual({ known: true, lastActivityAt: '2026-04-17T00:14:02.000Z' });
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).recognize!('TYZR00')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('rejects numbers TopYou does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TYZRZ000000001YQ', 'TYZR00000000001YQ', 'TYZRZ0000000001ZX', '00000000000000000001']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: IN_TRANSIT }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeTopyouNumber('tyzrz 0000-0000-01 yq')).toBe(DELIVERED);
    expect(normalizeTopyouNumber('tyzsb 0000-0000-01 yq')).toBe('TYZSB0000000001YQ');
  });

  it('routes a waybill filed under TopYou, or detected as one, to the adapter, which dates the delivery carrier’s clocks by place', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    const answer = await tracker.track({ number: DELIVERED, carrier: 'topyou' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'topyou', source: 'topyou', result: { current_stage: 'delivered' } });
    // Florida keeps Eastern daylight time from 8 March 2026.
    expect(answer.result.events[0]).toMatchObject({ time: '2026-03-11T13:02:00-04:00' });
    await expect(tracker.track({ number: DELIVERED }, { budgetMs: 3000 })).resolves.toMatchObject({ carrier: 'topyou', source: 'topyou' });
    expect(fetcher.mock.calls.every(([url]) => String(url) === TOPYOU_API)).toBe(true);
  });

  it('claims its waybills only', () => {
    expect(detectCarrierMatch(DELIVERED)).toMatchObject({ carrier: 'topyou', confidence: 'high' });
    for (const number of ['TYZRZ000000001YQ', 'TYZR00000000001YQ', 'TYZRZ0000000001ZX']) {
      expect(detectCarrierMatch(number).carrier, number).not.toBe('topyou');
    }
  });
});

describe('TopYou status vocabulary', () => {
  it('stages every wording in its map, with its code, the way the app asks', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code ?? null, entry.wording.toLowerCase()), entry.wording).toBe(entry.stage);
      // The scan comes from TopYou's map, which the sync files as mapped, not from the shared rules.
      expect(topyouStage(entry.code ?? '', entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'topyou', providerCode: entry.code, description: entry.wording }))
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
  });

  it('stages iMile’s sentences it relays after iMile’s step label by iMile’s map, and leaves other labels to the shared rules', () => {
    const relayed = (wording: string) => topyouStage('20', wording);
    expect(relayed('Delivery, Your order has arrived at 【Sample DS】')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(relayed('In Transit, Your order has been shipped from 【Sample DC】.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // A driver's reason is a failed attempt on the delivery run and a delay before it, as on iMile's own tracker.
    expect(relayed('Delivery, Traffic, strike, bad weather')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(relayed('In Transit, Traffic, strike, bad weather')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // A stock count moves nothing: no stage, and the app hears why.
    expect(relayed('Delivery, Inventory count scan')).toBeNull();
    expect(statusMap.gapNote?.('20', 'delivery, inventory count scan')).toMatch(/moves nothing/);
    // A sentence iMile's map does not know, or another carrier's label, goes on to the shared rules.
    expect(relayed('In Transit, Synthetic note')?.source).not.toBe('carrier_map');
    expect(topyouStage('15', 'In Transit, Arriving On Time')?.source).not.toBe('carrier_map');
    expect(relayed('Shipment, Your order has arrived at 【Sample DS】')?.source).not.toBe('carrier_map');
  });

  it('reads a pickup point’s notice to collect the parcel as waiting there, whether or not the tracker names the point', () => {
    const notice = (point: string) => `Arrived, The parcel has been delivered to ${point}. Please collect your parcel promptly at ${point} using your pickup code. `
      + `If you have any questions, please contact the pickup point at ${point}.`;
    expect(topyouStage('20', notice('【】'))).toEqual({ stage: 'ready_for_pickup', source: 'carrier_map' });
    expect(topyouStage('20', notice('【Sample Point】'))).toEqual({ stage: 'ready_for_pickup', source: 'carrier_map' });
    // Ecoscooting's arrival at the pickup point, after a label.
    const inbound = 'PUDO Inbound Success, Your shipment has arrived at parcelshop and you‘ll receive pickup instructions shortly';
    expect(topyouStage('20', inbound)).toEqual({ stage: 'ready_for_pickup', source: 'carrier_map' });
    expect(scanTemplate('topyou', { providerCode: '20', description: inbound, stage: 'ready_for_pickup' })?.id).toBe('pickup_ready_soon');
  });

  it('reads PostNord’s shop that keeps the parcel, by its name, as waiting there, and its terminal as on the way', () => {
    expect(topyouStage('20', 'The parcel has arrived at Sample Butik.')).toEqual({ stage: 'ready_for_pickup', source: 'carrier_map' });
    expect(topyouStage('20', 'The parcel has arrived at the terminal.')?.stage).toBe('in_transit');
  });

  it('reads DPD’s relayed scans in Austria, up to a parcel left uncollected at a Pickup parcelshop', () => {
    const relayed = [
      ['In parcel delivery center', 'in_transit'], ['In delivery', 'out_for_delivery'],
      ['Unfortunately, consignee not present. Notification was left.', 'failed_attempt'],
      ['Parcel was handed over to Pickup parcel shop', 'ready_for_pickup'], ['Takeover by Pickup parcel shop', 'ready_for_pickup'],
      ['Parcel was not picked up', 'exception'],
    ] as const;
    for (const [wording, stage] of relayed) expect(topyouStage('20', wording), wording).toEqual({ stage, source: 'carrier_map' });
  });

  it('reads the delivery carrier’s pickup point after the customs release as waiting there', () => {
    expect(topyouStage('20', 'Ready For Pickup')).toEqual({ stage: 'ready_for_pickup', source: 'carrier_map' });
  });

  it('reads the Russian delivering partner’s hand-overs after the customs as steps in transit, not an acceptance', () => {
    for (const wording of ['Released by custom house and handed over to delivery', 'Handed over for delivery within Russia']) {
      expect(topyouStage('20', wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    expect(topyouStage('20', 'Handed over to the customs')).toEqual({ stage: 'customs', source: 'carrier_map' });
    // Cleared and released, not held.
    expect(topyouStage('20', 'Import customs clearance and customs release')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // Taken into the clearance warehouse after that release.
    expect(topyouStage('20', 'Customs clearance warehouse entry')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(topyouStage('20', 'Customs clearance warehouse outbound')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
  });

  it('lets a delivered or returned code settle a scan, then the shared rules, then the code', () => {
    expect(topyouStage('30', 'Synthetic note')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(topyouStage('40', 'Out for delivery')).toEqual({ stage: 'returned', source: 'carrier_map' });
    expect(topyouStage('15', 'Out for delivery, Out for delivery with the U.S. Postal Service'))
      .toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(topyouStage('25', 'Synthetic note')).toEqual({ stage: 'customs', source: 'carrier_map' });
    // A parcel that was destroyed stays a problem.
    expect(topyouStage('35', 'Shipment has been destroyed')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(topyouStage('99', 'Synthetic note')).toBeNull();
    expect(statusMapAnswer({ carrier: 'topyou', providerCode: '99', description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
  });
});
