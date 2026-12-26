import { DateTime } from 'luxon';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { readLateRegistrations } from '../../core/result/registration.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, DHLINK_API, DhlinkTracker } from './adapter.js';
import { DHLINK_LAST_LEGS, normalizeDhlinkNumber, parseDhlink } from './parser.js';
import { sameInstantIdentityPolicy } from './identity.js';
import { dhlinkEnglish, dhlinkStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const WAREHOUSE = 'XYT9900000001US';
const WAREHOUSE_OWN = 'FC9912310000001';
const POSTAL = 'LV990000006CN';
const LINE = 'FC9912310000003';
const UNKNOWN = 'XYT9900000099US';
const LATER = Date.parse('2026-04-01T00:00:00Z');

type Row = Record<string, unknown>;
type Parcel = Row & { trackinfoList: Row[] };
type Envelope = { code: unknown; msg: unknown; data: { trackList: Parcel[] } };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Envelope;
const changed = (name: string, change: (parcel: Parcel, envelope: Envelope) => void) => {
  const envelope = fixture(name);
  change(envelope.data.trackList[0]!, envelope);
  return envelope;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': typeof body === 'string' ? 'text/html' : 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const timeline = (events: readonly Row[] | undefined) => events!.map((event) => [event.time ?? event.local_time, event.provider_code ?? null, event.stage ?? null, event.location ?? null]);
// The firewall's page, with its message written by a script and its ids invented.
const BLOCK_PAGE = '<!doctype html><html><head><meta charset=utf-8><title>403 Forbidden</title></head><body><div class=et id=et></div>'
  + '<span class=emu>https://www.dhlink.com/stage-api/trbiz/track/queryTrack</span><p>00000000_ZZ-000-000000_00000-00000</p>'
  + '<script>e("et").innerText=0==n?"抱歉，您的请求被阻断了":"Sorry, you have been blocked"</script></body></html>';

it.each([
  ['Parcel departed from transit facility.', 'in_transit'],
  ['In transit to next facility.', 'in_transit'],
  ['Flight arrived at destination country port', 'in_transit'],
  ['Package in transit to destination country', 'in_transit'],
  ['货物已清关完成， Import Customs Clearance Complete', 'in_transit'],
  ['货物已清关完成，Import customs clearance complete', 'in_transit'],
  ['Customs released', 'in_transit'],
  ['Flight arrived, pallet breakdown in progress', 'in_transit'],
  ['Item outbound in sorting center.', 'in_transit'],
  ['Picked up at destination airport', 'in_transit'],
  ['Departed from origin airport', 'in_transit'],
  ['Customs deconsolidation delay', 'customs'],
  ['包裹清关中', 'customs'],
  ['包裹已交付邮局', 'in_transit'],
  ['Pallet deconsolidation in progress', 'in_transit'],
] as const)('maps the DHLink scan %s to %s', (wording, stage) => {
  const payload = changed('swiftx-at-warehouse', (parcel) => {
    parcel.trackinfoList.push({ trackTime: '2026-03-03 14:00:00', createDate: null, place: null, info: wording, nodeCode: null, nodeName: null });
  });
  expect(parseDhlink(payload, WAREHOUSE, LATER).events?.[0]).toMatchObject({
    description: wording, stage, stage_source: 'carrier_map',
  });
});

it('keeps a delayed flight estimate without a movement stage', () => {
  const wording = 'Flight delayed. Estimated departure: Oct. 6';
  const payload = changed('swiftx-at-warehouse', (parcel) => {
    parcel.trackinfoList.push({ trackTime: '2026-03-03 14:00:00', createDate: null, place: null, info: wording, nodeCode: null, nodeName: null });
  });
  const newest = parseDhlink(payload, WAREHOUSE, LATER).events?.[0];
  expect(newest).toMatchObject({ description: wording });
  expect(newest?.stage).toBeUndefined();
});

describe('DHLink HTTP adapter', () => {
  it('asks the tracking page’s lookup for the whole number once, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('swiftx-at-warehouse')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new DhlinkTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' xyt-9900 0000-01us ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(DHLINK_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json;charset=UTF-8', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(JSON.parse(String(init!.body))).toEqual({ trackNos: [WAREHOUSE], state: '', language: 'EN' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'dhlink', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads the warehouse’s nodes and hands the last leg to SwiftX', () => {
    const result = parseDhlink(fixture('swiftx-at-warehouse'), WAREHOUSE, LATER);
    expect(result).toEqual({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      // Recorded minutes after their clocks, which would still be ahead on the US's: DHLink's Beijing time.
      last_status_text: 'Package departed from the warehouse', last_update: '2026-03-02T15:51:13+08:00',
      expected_delivery: null, delivery_carrier: 'swiftx', delivery_tracking_number: 'SWX990000000000000001', destination_country: 'US',
      events: [
        { time: '2026-03-02T15:51:13+08:00', description: 'Package departed from the warehouse', provider_code: 'WH011', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-03-02T13:51:49+08:00', description: 'Package received & scanned at warehouse', provider_code: 'WH001', stage: 'accepted', stage_source: 'carrier_map' },
      ],
    });
    // The DHLink number, the order id and the feeds' and rows' ids are never read.
    expect(JSON.stringify(result)).not.toMatch(/FC9912310000001|99000000001|9900000000001|ZZ0000|P9901/);
    // The parcel's own DHLink number finds it too.
    expect(parseDhlink(fixture('swiftx-at-warehouse'), WAREHOUSE_OWN, LATER).delivery_carrier).toBe('swiftx');
    // The tracker then asks SwiftX's adapter for its own number.
    expect(deliveryHandoff('dhlink', WAREHOUSE, result)).toEqual({ carrier: 'swiftx', number: 'SWX990000000000000001', basis: 'partner' });
  });

  it('names the partner under its own number when the parcel carries it, keeping the clocks of a parcel with no last leg', () => {
    const swiftx = 'SWX990000000000000002';
    const result = parseDhlink(changed('usps-relayed', (parcel) => { parcel.trackno = swiftx; }), swiftx, LATER);
    expect(result).toMatchObject({ delivery_carrier: 'swiftx', delivery_tracking_number: swiftx });
    expect(result.events).toEqual(parseDhlink(fixture('usps-relayed'), LINE, LATER).events);
    // A host that filed the parcel under SwiftX reads DHLink's answer as an earlier leg of it, not as another carrier's.
    expect(deliveryHandoff('dhlink', swiftx, result)).toEqual({ carrier: 'swiftx', number: swiftx, basis: 'partner' });
    // The last leg's number asked names the leg too.
    const lastAsked = parseDhlink(changed('swiftx-at-warehouse', (parcel) => { parcel.trackno = 'SWX990000000000000001'; }), 'SWX990000000000000001', LATER);
    expect(lastAsked).toMatchObject({ delivery_carrier: 'swiftx', delivery_tracking_number: 'SWX990000000000000001' });
    expect(lastAsked.events).toEqual(parseDhlink(fixture('swiftx-at-warehouse'), WAREHOUSE, LATER).events);
    // A last leg in no layout is the partner, so the parcel's own number names no one.
    const otherLeg = parseDhlink(changed('usps-relayed', (parcel) => { parcel.trackno = swiftx; parcel.lastTurnNo = '9400100000000000000001'; }), swiftx, LATER);
    expect([otherLeg.delivery_carrier, otherLeg.delivery_tracking_number]).toEqual([undefined, undefined]);
  });

  it('reads a line’s order or a partner’s label after DHLink took the parcel as no step back', async () => {
    const row = (trackTime: string, info: string) => ({ trackTime, createDate: null, place: null, info, nodeCode: null, nodeName: null });
    const envelope = changed('swiftx-at-warehouse', (parcel) => {
      parcel.trackinfoList.push(row('2026-03-01 09:00:00', '货物电子信息已经收到'), row('2026-03-02 14:10:00', 'Shipping Label Created'),
        row('2026-03-02 16:40:00', '货物电子信息已经收到'), row('2026-03-02 18:00:00', '国内清关完成'));
    });
    // The parser keeps the carrier's reading; the shared one reads the rows after the warehouse's scan.
    expect(parseDhlink(envelope, WAREHOUSE, LATER).events!.filter((event) => event.stage === 'registered')).toHaveLength(3);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(envelope));
    const { result } = await createTracker({ fetcher, providers: [], env: {} }).track({ number: WAREHOUSE, carrier: 'dhlink' }, { budgetMs: 3000 });
    expect(result.events.map((event) => [event.description, event.stage, event.stage_source])).toEqual([
      ['Customs export clearance completed', 'in_transit', 'carrier_map'],
      // The electronic data told again word for word is a notice on the stage the parcel had.
      ['货物电子信息已经收到', 'in_transit', 'none'],
      ['Package departed from the warehouse', 'in_transit', 'carrier_map'],
      ['Shipping Label Created', 'in_transit', 'carrier_map'],
      ['Package received & scanned at warehouse', 'accepted', 'carrier_map'],
      ['货物电子信息已经收到', 'registered', 'carrier_map'],
    ]);
  });

  it('reads a receipt after DHLink moved the parcel on as no step back', () => {
    const row = (trackTime: string, info: string) => ({ trackTime, createDate: null, place: null, info, nodeCode: null, nodeName: null });
    const result = parseDhlink(changed('swiftx-at-warehouse', (parcel) => {
      parcel.trackinfoList.push(row('2026-03-02 14:30:00', '中国邮政 已收取邮件'), row('2026-03-02 18:58:00', '中国邮政 已收取邮件'));
    }), WAREHOUSE, LATER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(timeline(result.events).map((entry) => entry[2])).toEqual(['in_transit', 'in_transit', 'accepted', 'accepted']);
  });

  it('reads the pending delivery in transit, and as the round only after the round', () => {
    const row = (trackTime: string, info: string, nodeCode: string | null = null) =>
      ({ trackTime, createDate: null, place: null, info, nodeCode, nodeName: null });
    const read = (...rows: Row[]) => parseDhlink(changed('swiftx-at-warehouse', (parcel) => { parcel.trackinfoList.unshift(...rows); }),
      WAREHOUSE, LATER);
    const pickup = row('2026-03-03 10:00:00', 'Package picked up by last-mile carrier', 'TQ001');
    const pending = row('2026-03-05 09:00:00', 'Out for delivery', 'DE002');
    // Straight after the pickup, it can come days before the partner's first hub scan.
    expect(read(pending, pickup)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Pending delivery' });
    // Shown by the node's name, with DHLink's words beside it, and in DHLink's words once it is the round.
    expect(read(pending, pickup).events![0]).toMatchObject({ description: 'Pending delivery', original_description: 'Out for delivery' });
    // Beside the partner's scans between its hubs, after DHLink's own trucking, and at the partner's local facility, it
    // comes before the round.
    for (const before of [row('2026-03-05 08:00:00', 'In Transit to Next Facility'),
      row('2026-03-05 08:00:00', 'Shipment in transit for trunk transfer to destination hub'),
      row('2026-03-05 08:00:00', 'Parcel received by local Facility.')]) {
      expect(read(pending, before, pickup)).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    }
    // The round came first: no step back.
    const round = row('2026-03-05 08:00:00', 'Out for Delivery');
    expect(read(pending, round, pickup).events![0]).toMatchObject({ description: 'Out for delivery' });
    expect(read(pending, round, pickup).events![0]).not.toHaveProperty('original_description');
    expect(read(pending, round, pickup)).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    expect(timeline(read(pending, round, pickup).events).slice(0, 2).map((entry) => entry[2])).toEqual(['out_for_delivery', 'out_for_delivery']);
  });

  it('reads the pending delivery after the partner’s last depot, or beside the partner’s own round, as the round', () => {
    const row = (trackTime: string, info: string, nodeCode: string | null = null) =>
      ({ trackTime, createDate: null, place: null, info, nodeCode, nodeName: null });
    const read = (...rows: Row[]) => parseDhlink(changed('swiftx-at-warehouse', (parcel) => { parcel.trackinfoList.unshift(...rows); }), WAREHOUSE, LATER);
    const pending = { ...row('2026-03-05 09:00:00', 'Out for delivery', 'DE002'), nodeName: 'Pending delivery' };
    for (const depot of ['The shipment has been processed in the delivery base', 'Arrived at GOFO Regional Destination Facility',
      'Arrived at Overseas Delivery Office Overseas Trail']) {
      expect(read(pending, row('2026-03-05 05:00:00', depot)).events![0], depot).toMatchObject({ description: 'Out for delivery', stage: 'out_for_delivery', stage_source: 'carrier_map' });
    }
    // Royal Mail's delivery office names itself in the place, of the scan before or of the pending delivery.
    const arrived = row('2026-03-05 05:00:00', 'Shipment Received in Depot');
    for (const place of ['GB SAMPLE DO', 'Sample DO,GB']) {
      expect(read(pending, { ...arrived, place }).events![0], place).toMatchObject({ stage: 'out_for_delivery' });
      expect(read({ ...pending, place }, arrived).events![0], place).toMatchObject({ stage: 'out_for_delivery' });
    }
    for (const place of ['Sample International LC,GB', 'Sampleville, DO', '']) {
      expect(read(pending, { ...arrived, place }).events![0], place).toMatchObject({ description: 'Pending delivery', stage: 'in_transit' });
    }
    // The partner's own row of the scan gives its words and stage: its round, or a scan between its hubs.
    expect(read(pending, row('2026-03-05 09:00:00', 'Loaded to movement / tour vehicle')).events![0])
      .toMatchObject({ description: 'Loaded to movement / tour vehicle', provider_code: 'DE002', stage: 'out_for_delivery' });
    const between = read(pending, row('2026-03-05 09:00:00', 'In Transit to Next Facility'), row('2026-03-04 09:00:00', 'Courier is out for delivery'));
    expect(between.events![0]).toMatchObject({ description: 'In Transit to Next Facility', stage: 'in_transit' });
    // A row stored as DHLink worded it is the same scan.
    const stored = { providerCode: 'DE002', stage: 'in_transit', description: 'Out for delivery', location: '' };
    expect(sameInstantIdentityPolicy.matches!({ ...stored, description: 'In Transit to Next Facility' }, stored)).toBe(true);
    expect(sameInstantIdentityPolicy.matches!({ ...stored, providerCode: 'DE001' }, stored)).toBe(false);
  });

  it('reads DHLink’s delivered node as no delivery when the partner’s row or later scans say otherwise', () => {
    const row = (trackTime: string, info: string, nodeCode: string | null = null, createDate: string | null = null) =>
      ({ trackTime, createDate, place: null, info, nodeCode, nodeName: null });
    const read = (...rows: Row[]) => parseDhlink(changed('swiftx-at-warehouse', (parcel) => {
      Object.assign(parcel, { destCountryCode: 'DE', lastTurnNo: null, state: 3 });
      parcel.trackinfoList.unshift(...rows);
    }), WAREHOUSE, LATER);
    const node = { ...row('2026-03-05 09:00:00', 'Shipment has delivered at 2026-03-05 09:00:00', 'DE001'), nodeName: 'Delivered' };
    const stages = (...rows: Row[]) => read(...rows).events!.slice(0, rows.length).map((event) => event.stage);
    expect(read(node)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Shipment has delivered' });
    // The partner's own row of the scan: its words and stage, whatever DHLink counts.
    expect(read(node, row('2026-03-05 09:00:00', 'IN TRANSIT'))).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'IN TRANSIT' });
    expect(read(node, row('2026-03-05 09:00:00', 'The parcel was delivered'))).toMatchObject({ current_stage: 'delivered', last_status_text: 'Shipment has delivered' });
    // DHL's attempt that sends the parcel to a shop: the shop has it, until the recipient collects it or a new round delivers it.
    const attempt = row('2026-03-05 07:00:00', 'DELIVERY NOT POSSIBLE. PICKUP INFORMATION WILL FOLLOW BY MAIL');
    expect(read(node, attempt)).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Ready for pickup' });
    expect(stages(row('2026-03-07 15:00:00', 'THE RECIPIENT HAS PICKED UP THE SHIPMENT FROM THE RETAIL OUTLET'), node, attempt))
      .toEqual(['delivered', 'ready_for_pickup', 'failed_attempt']);
    expect(stages(node, row('2026-03-05 08:00:00', 'Courier is out for delivery'), attempt)).toEqual(['delivered', 'out_for_delivery', 'failed_attempt']);
    // The collection comes as the node too, after the shop's or after the shop's own row, or beside DHL's words for it.
    const collected = { ...row('2026-03-07 15:00:00', 'Shipment has delivered at 2026-03-07 15:00:00', 'DE001'), nodeName: 'Delivered' };
    expect(stages(collected, node, attempt)).toEqual(['delivered', 'ready_for_pickup', 'failed_attempt']);
    expect(stages(collected, row('2026-03-05 09:00:00', 'THE SHIPMENT IS READY FOR PICK-UP AT THE RETAIL OUTLET'), attempt)).toEqual(['delivered', 'ready_for_pickup', 'failed_attempt']);
    expect(read(collected, row('2026-03-07 15:00:00', 'The parcel was delivered'), attempt)).toMatchObject({ current_stage: 'delivered' });
    // A delivery on the day of its round stands before a line's row days later.
    expect(stages(row('2026-03-07 10:00:00', 'Package departed from the warehouse'), node, row('2026-03-05 07:00:00', 'Courier is out for delivery')))
      .toEqual(['in_transit', 'delivered', 'out_for_delivery']);
    // A scan more than a day later, or a later round when both clocks are known: DHLink's count is of a delivery that was none.
    const moving = read(row('2026-03-06 10:00:00', 'Package departed from the warehouse'), node);
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    // It shows the step it was, not DHLink's words for a delivery.
    expect(moving.events![1]).toMatchObject({ description: 'In transit', original_description: 'Shipment has delivered', stage: 'in_transit' });
    const round = '2026-03-05 09:10:00';
    expect(read(row(round, 'Courier is out for delivery', null, '2026-03-05 09:15:00'), { ...node, createDate: '2026-03-05 09:05:00' }))
      .toMatchObject({ current_stage: 'out_for_delivery' });
    // Two feeds' clocks can put an earlier scan after the delivery: within a day, it stands.
    expect(read(row('2026-03-05 20:00:00', 'Package picked up by last-mile carrier'), node)).toMatchObject({ current_stage: 'delivered' });
    expect(stages(row(round, 'Courier is out for delivery'), node)).toEqual(['out_for_delivery', 'delivered']);
  });

  // A row with a node and the feed's own words beside DHLink's.
  const fed = (trackTime: string, nodeCode: string, info: string, originalInfo: string, more: Row = {}) =>
    ({ trackTime, createDate: null, place: null, info, nodeCode, nodeName: 'Synthetic node', originalInfo, ...more });
  const readFed = (...rows: Row[]) => parseDhlink(changed('swiftx-at-warehouse', (parcel) => { parcel.trackinfoList.unshift(...rows); }), WAREHOUSE, LATER);

  it.each([
    // A clearance under way or with the broker is none done.
    ['QG002', 'Customs clearance in progress', 'Customs clearance in progress', 'customs', false],
    ['QG002', 'ZZZ, Customs clearance agent received the shipment in destination country.', 'Customs clearance agent received the shipment', 'customs', true],
    ['QG002', '出口海关/放行', 'Customs export clearance completed', 'in_transit', true],
    ['QG001', 'Arriving at the departure airport in the process of arranging', 'Arriving at the airport - arranging flights', 'in_transit', true],
    ['QG001', '送交出口海关', 'Item Presented to Customs', 'customs', true],
    ['JH001', 'Export customs clearance completed', 'Customs export clearance completed', 'in_transit', true],
    // A flight DHLink expects is no hand-over to the airline, nor a flight on its way.
    ['JH001', '预计配载航班1月2日,Expected flight on January 2nd', 'Expected flight on January 2nd', 'in_transit', true],
    ['FA001', 'Flight ETD Mar\u200c 4.', 'Flight ETD Mar 4', 'in_transit', false],
    ['AD001', '航班已到达,清关拆板中 The flight has arrived, customs clearance and unpacking are underway',
      'The flight has arrived, customs clearance and unpacking are underway', 'customs', true],
    ['TQ001', 'Customs clearance to release', 'Customs released', 'in_transit', true],
    // The English says a delivery was made; the port's was.
    ['TQ001', '目的港已提货 Delivery has been made at the destination port', 'Picked up at destination airport', 'in_transit', true],
    // A label is no step back from the node.
    ['TQ001', 'Shipping Label Created', 'Shipping Label Created', 'in_transit', false],
    ['TQ001', 'Accepted at USPS Facility', 'Accepted at USPS Facility', 'in_transit', false],
  ] as const)('shows what the feed of %s says instead of the node: %s', (code, original, shown, stage, worded) => {
    const event = readFed(fed('2026-03-04 09:00:00', code, 'Synthetic node wording', original)).events![0]!;
    expect(event).toMatchObject({ description: shown, provider_code: code, stage, stage_source: 'carrier_map' });
    if (worded) expect(event.original_description).toBe(original.replace(/\.$/, ''));
    else expect(event).not.toHaveProperty('original_description');
    // The map reads the shown words the same way, and the scan stored with DHLink's words is the same one.
    expect(statusMapAnswer({ carrier: 'dhlink', providerCode: code, description: shown })).toEqual({ kind: 'mapped', stage });
    const stored = { providerCode: code, stage: 'in_transit', description: 'Synthetic node wording', location: 'Sampleville' };
    expect(sameInstantIdentityPolicy.matches!({ ...stored, description: shown, location: '' }, stored)).toBe(true);
    expect(sameInstantIdentityPolicy.matches!({ ...stored, description: shown, providerCode: 'WH011' }, stored)).toBe(false);
  });

  it('keeps DHLink’s words where the feed says the node’s own step or nothing the map knows', () => {
    const nodes = [['QG002', 'Customs import clearance completed, awaiting pickup by local carrier', ['清关完成/Customs clearance completed', '目的国清关完成', 'Synthetic note']],
      ['QG001', 'Customs export clearance completed', ['Domestic customs clearance completed.', '出口清关完成  Export customs clearance completed', '国内清关完成']],
      ['JH001', 'Package handed over to airline', ['Handed over to airline.', '已交承运商运输', '']],
      ['AD001', 'Package arrived at destination country', ['飞机进港', 'Arrived at destination airport']]] as const;
    for (const [code, info, originals] of nodes) for (const original of originals) {
      const event = readFed(fed('2026-03-04 09:00:00', code, info, original)).events![0]!;
      expect(event, original).toMatchObject({ description: info, stage: 'in_transit', stage_source: 'carrier_map' });
      expect(event, original).not.toHaveProperty('original_description');
    }
  });

  it('reads the pending delivery by its feed’s words: a round, or the step DHLink words as one', () => {
    const pending = (original: string, more?: Row) => readFed(fed('2026-03-05 09:00:00', 'DE002', 'Out for delivery', original, more),
      fed('2026-03-03 10:00:00', 'TQ001', 'Package picked up by last-mile carrier', '')).events![0]!;
    for (const round of ['Out for Delivery', 'Parcel is out for delivery.', 'The driver is out for delivery', 'Out of delivery']) {
      expect(pending(round), round).toMatchObject({ description: 'Out for delivery', stage: 'out_for_delivery' });
      expect(pending(round), round).not.toHaveProperty('original_description');
    }
    expect(pending('In Transit to Next Facility')).toMatchObject({ description: 'In Transit to Next Facility', stage: 'in_transit' });
    expect(pending('Delivered to local carrier')).toMatchObject({ description: 'Handed over to last-mile carrier', original_description: 'Delivered to local carrier', stage: 'in_transit' });
    // The town its place names isn't told twice.
    expect(pending('SAMPLEVILLE NY 99901, Preparing for Delivery, Arrived at Post Office', { place: 'SAMPLEVILLE NY 99901, US' }))
      .toMatchObject({ description: 'Preparing for Delivery, Arrived at Post Office', stage: 'in_transit' });
    // Another feed's copy of DHLink's words at the same clock proves nothing.
    expect(readFed(fed('2026-03-05 09:00:00', 'DE002', 'Out for delivery', 'In Transit to Next Facility'),
      { ...fed('2026-03-05 09:00:00', '', 'Out for delivery', ''), nodeCode: null, nodeName: null }).events![0]).toMatchObject({ description: 'In Transit to Next Facility', stage: 'in_transit' });
    // DHLink's own words again are no proof, nor is a round straight after GOFO's truck left a hub.
    expect(pending('Out for delivery')).toMatchObject({ description: 'Pending delivery', stage: 'in_transit' });
    expect(readFed(fed('2026-03-05 09:00:00', 'DE002', 'Out for delivery', 'Out for Delivery'),
      { ...fed('2026-03-05 08:00:00', '', 'Departed GOFO Regional Hub', ''), nodeCode: null, nodeName: null }).events![0]).toMatchObject({ description: 'In Transit to Next Facility', stage: 'in_transit' });
    // The day its round promises, on the destination's clock.
    const promised = parseDhlink(changed('usps-relayed', (parcel) => {
      parcel.state = 2;
      parcel.trackinfoList = [fed('2026-01-24 06:18:00', 'DE002', 'Out for delivery', 'Out for Delivery, Expected Delivery by 7:40pm', { place: 'SAMPLEVILLE, NY, US 99901' })];
    }), LINE, LATER);
    expect(promised).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-01-24' });
  });

  it('tells where the parcel was left, only to its owner, and trusts a delivery its feed tells', () => {
    const delivered = (original: string, ...later: Row[]) => readFed(...later, fed('2026-03-05 09:00:00', 'DE001', 'Shipment has delivered at 2026-03-05 09:00:00', original));
    for (const [original, shown, spot] of [
      ['Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact help@example.com', 'Delivered, Door/Yard', 'Door/Yard'],
      ['Delivered by Mailbox, PIN: No, Door NO: -. If you have any questions, please contact help@example.com', 'Delivered by Mailbox', 'Mailbox'],
      ['Parcel has been delivered.(Front door)', 'Parcel has been delivered.(Front door)', 'Front door'],
      ['Delivered. Position: Front door(中文:Delivered. Position: Front door)', 'Delivered. Position: Front door', 'Front door'],
    ] as const) {
      const result = delivered(original);
      expect(result, original).toMatchObject({ current_stage: 'delivered', last_status_text: shown, delivery_note: spot });
      expect(viewerText(normalizeCarrierResult(result)), original).not.toMatch(/door|mailbox|example\.com/i);
      expect(JSON.stringify(result), original).not.toMatch(/example\.com|PIN/);
    }
    const line = { ...fed('2026-03-07 10:00:00', '', 'Package departed from the warehouse', ''), nodeCode: null, nodeName: null };
    // A line's row days later unsettles DHLink's node, not a delivery told in the partner's words.
    for (const [original, stage] of [['Delivered', 'in_transit'], ['Delivered; Parcel was delivered successfully.', 'delivered']] as const) {
      const result = delivered(original, line);
      expect(result.events![1], original).toMatchObject({ stage });
      expect(result, original).not.toHaveProperty('delivery_note');
    }
    // The station's scan or the shop's under the node is no delivery, whatever DHLink counts.
    expect(delivered('Arrived at GOFO Delivery Station')).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Arrived at GOFO Delivery Station' });
    expect(delivered('THE SHIPMENT IS READY FOR PICK-UP AT THE RETAIL OUTLET')).toMatchObject({ current_stage: 'ready_for_pickup' });
  });

  it('reads PostNord’s scans, the rows that name a town, on Beijing’s clock', () => {
    const row = (trackTime: string, place: string, info: string) =>
      ({ trackTime, createDate: '2026-03-20 12:00:00', place, info, nodeCode: null, nodeName: null });
    const result = parseDhlink(changed('swiftx-at-warehouse', (parcel) => {
      Object.assign(parcel, { destCountryCode: 'SE', lastTurnNo: 'UJ990000006SE' });
      parcel.trackinfoList = [row('2026-03-10 17:54:02', 'Sampleby,SE', 'Delivered'), row('2026-03-08 06:18:00', '', 'Package picked up by last-mile carrier'),
        row('2026-03-07 05:06:00', 'ARN,SE', 'Package arrived at destination country')];
    }), WAREHOUSE, LATER);
    // DHLink's own rows keep their wall clock: Stockholm's or Beijing's could be theirs.
    expect(timeline(result.events)).toEqual([['2026-03-10T17:54:02+08:00', null, 'delivered', 'Sampleby, SE'],
      ['2026-03-08T06:18:00', null, 'in_transit', null], ['2026-03-07T05:06:00', null, 'in_transit', 'ARN, SE']]);
  });

  it('leaves out a destination’s code that names no place, alone twice or after Amsterdam’s airport', () => {
    const placed = (place: string) => parseDhlink(changed('swiftx-at-warehouse', (parcel) => {
      parcel.destCountryCode = 'DE';
      parcel.trackinfoList = [{ trackTime: '2026-03-10 09:00:00', createDate: '2026-03-20 12:00:00', place, info: 'Picked up at destination airport', nodeCode: null, nodeName: null }];
    }), WAREHOUSE, LATER).events![0]!;
    expect(placed('DE DE,DE')).not.toHaveProperty('location');
    expect(placed('AMS,DE')).toMatchObject({ location: 'AMS' });
    // A Chinese city after its country's code is in China.
    expect(placed('CN SHANGHAI,DE')).toMatchObject({ time: '2026-03-10T09:00:00+08:00', location: 'CN SHANGHAI' });
  });

  it('reads CAN alone as Canada on a parcel bound there, and as Guangzhou’s airport elsewhere', () => {
    const placed = (destination: string, place: string) => parseDhlink(changed('swiftx-at-warehouse', (parcel) => {
      Object.assign(parcel, { destCountryCode: destination, lastTurnNo: null });
      parcel.trackinfoList = [{ trackTime: '2026-03-10 20:52:00', createDate: '2026-03-11 12:05:00', place, info: 'Package arrived at destination country', nodeCode: 'AD001', nodeName: null }];
    }), WAREHOUSE, LATER).events![0]!;
    // Canada names no place of the scan, whose clock is the Canadian post's.
    expect(placed('CA', 'CAN')).toMatchObject({ local_time: '2026-03-10T20:52:00' });
    expect(placed('CA', 'CAN')).not.toHaveProperty('location');
    // The airport comes with the destination's code after it.
    expect(placed('CA', 'CAN,CA')).toMatchObject({ time: '2026-03-10T20:52:00+08:00', location: 'CAN' });
    expect(placed('US', 'CAN')).toMatchObject({ time: '2026-03-10T20:52:00+08:00', location: 'CAN' });
  });

  it('shows an import clearance in China, before the flight, as a clearance alone', () => {
    const cleared = (place: string | null) => parseDhlink(changed('swiftx-at-warehouse', (parcel) => {
      parcel.trackinfoList.unshift({ trackTime: '2026-03-04 09:00:00', createDate: '2026-03-04 09:05:00', place, nodeCode: 'QG002', nodeName: null,
        info: 'Customs import clearance completed, awaiting pickup by local carrier' });
    }), WAREHOUSE, LATER).events![0]!;
    const original = 'Customs import clearance completed, awaiting pickup by local carrier';
    for (const place of ['SHANGHAI,US', '广州市,US']) {
      expect(cleared(place), place).toMatchObject({ description: 'Customs clearance completed', original_description: original, provider_code: 'QG002', stage: 'in_transit' });
    }
    for (const place of [null, 'LAX,US']) {
      expect(cleared(place), String(place)).toMatchObject({ description: original, stage: 'in_transit' });
      expect(cleared(place), String(place)).not.toHaveProperty('original_description');
    }
    // A row stored with DHLink's words is the same scan.
    const stored = { providerCode: 'QG002', stage: 'in_transit', description: original, location: 'SHANGHAI' };
    expect(sameInstantIdentityPolicy.matches!({ ...stored, description: 'Customs clearance completed' }, stored)).toBe(true);
    expect(sameInstantIdentityPolicy.matches!({ ...stored, description: 'Customs clearance completed' }, { ...stored, providerCode: 'QG001', description: 'Customs export clearance completed' })).toBe(false);
  });

  it('shows DHLink’s own nodes in Chinese in English, and a wording in both languages in its English half', () => {
    expect(dhlinkEnglish('国内清关完成')).toBe('Customs export clearance completed');
    expect(dhlinkEnglish('Arriving at the airport - arranging flights/到达机场-安排航班中')).toBe('Arriving at the airport - arranging flights');
    expect(dhlinkEnglish('到达机场-安排航班中')).toBe('Arriving at the airport - arranging flights');
    for (const wording of ['Sample wording/国内清关完成', '已入库', 'Customs export clearance completed']) expect(dhlinkEnglish(wording), wording).toBeUndefined();
    // The map stages the English as it does the Chinese.
    for (const wording of ['国内清关完成', 'Arriving at the airport - arranging flights/到达机场-安排航班中']) {
      expect(statusMap.stage(null, normalizeStatusWording(dhlinkEnglish(wording)!)), wording).toBe(statusMap.stage(null, normalizeStatusWording(wording)));
    }
  });

  it('keeps one row per scan, preferring DHLink’s node and English, and drops the destination code from Chinese places', () => {
    const result = parseDhlink(fixture('postal-delivered'), POSTAL, LATER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Shipment has delivered', last_update: null, last_update_local: '2026-02-20T15:10:00' });
    expect(result.destination_country).toBeUndefined();
    expect(result.delivery_carrier).toBeUndefined();
    // Scans with a place in China, on either row, are on Beijing time. The destination's are not
    // placed: the reply names no destination here.
    expect(timeline(result.events)).toEqual([
      ['2026-02-20T15:10:00', 'J014', 'delivered', null],
      ['2026-02-20T07:15:00', 'J013', 'out_for_delivery', null],
      ['2026-02-19T08:00:00', null, 'in_transit', null],
      ['2026-02-12T21:03:00', 'EUBJ010', 'in_transit', null],
      ['2026-02-10T12:15:28+08:00', null, 'in_transit', 'Sampleport'],
      ['2026-02-09T02:47:17+08:00', null, 'in_transit', 'Sampleport'],
      ['2026-02-09T01:06:58+08:00', null, 'customs', 'Sampleport'],
      // China Post's receipt, after the warehouse sent the parcel off: no step back.
      ['2026-02-08T13:00:03+08:00', null, 'in_transit', 'Sampletown'],
      ['2026-02-07T14:43:38+08:00', null, 'in_transit', '示例省'],
      ['2026-02-07T14:37:38+08:00', null, 'accepted', '示例市'],
      ['2026-02-06T23:11:47+08:00', 'EUBJ007', 'accepted', '示例市'],
    ]);
    expect(result.events!.map((event) => event.description)).toEqual(expect.arrayContaining(['Handed over to Airlines', 'Item Presented to Customs', '已出库']));
    expect(result.events!.some((event) => /已妥投|安排投递|飞机到达进港|送交出口海关/.test(String(event.description)))).toBe(false);
  });

  it('keeps one row of a scan relayed twice in two formats, with the ZIP codes', () => {
    const result = parseDhlink(fixture('usps-relayed'), LINE, LATER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', destination_country: 'US',
      last_update: '2026-01-24T16:07:00-05:00', delivered_at: '2026-01-24T16:07:00-05:00' });
    expect(result.last_update_local).toBeUndefined();
    // USPS's offices keep their state's time. DHLink's rows recorded before a US clock could have
    // struck keep its Beijing time; the others could be on either and stay wall clocks.
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.description, event.stage, event.location ?? null])).toEqual([
      ['2026-01-24T16:07:00-05:00', 'Delivered', 'delivered', 'SAMPLEVILLE, NY, 99901'],
      ['2026-01-24T16:02:00-05:00', 'SAMPLEVILLE, NY 99901, No Access to Delivery Location', 'failed_attempt', 'SAMPLEVILLE, NY, 99901'],
      ['2026-01-24T06:18:00-05:00', 'SAMPLEVILLE, NY, US 99901, Out for Delivery, Expected Delivery by 7:40pm', 'out_for_delivery', 'SAMPLEVILLE, NY, 99901, US'],
      // The office's place comes from the scan's other row.
      ['2026-01-20T11:42:00-05:00', 'EXAMPLETON, NJ 99902, Arrived Shipping Partner Facility, USPS Awaiting Item', 'in_transit', 'EXAMPLETON, NJ, 99902'],
      ['2026-01-19T00:01:04', '货物已交UPS/USPS/Fedex,The goods have been delivered to UPS/USPS/Fedex', 'in_transit', null],
      ['2026-01-16T20:20:00+08:00', 'Flight arrival', 'in_transit', null],
      ['2026-01-16T00:48:29', 'Customs clearance completed', 'in_transit', null],
      ['2026-01-13T18:40:00+08:00', 'Flight departure', 'in_transit', null],
      // A place of placeholders and a country code alone names no place.
      ['2026-01-09T01:30:42+08:00', 'The package has sent from the warehouse', 'in_transit', null],
      ['2026-01-06T20:47:56+08:00', 'The collection warehouse has completed sorting', 'accepted', null],
      ['2026-01-03T17:58:49+08:00', 'Arrive at the collection warehouse', 'accepted', null],
    ]);
  });

  it("keeps the stage before USPS's relayed label and leaves the label's town out of its place", () => {
    const label = 'SAMPLEVILLE, NY, USPS Awaiting Item, Shipping Label Created -> A shipping label has been prepared for your item. '
      + 'A delivery date will be provided when USPS receives the package; contact the shipper or shipping partner with any inquiries.';
    const withLabel = (keep: (rows: Row[]) => Row[], state?: number) => parseDhlink(changed('usps-relayed', (parcel) => {
      if (state !== undefined) parcel.state = state;
      const rows = parcel.trackinfoList;
      const row = { ...rows.at(-1)!, info: label, place: 'SAMPLEVILLE, NY, US', trackTime: '2026-01-04 05:51:00', createDate: '2026-01-04 19:10:00' };
      parcel.trackinfoList = keep([...rows.slice(0, -2), row, ...rows.slice(-2)]);
    }), LINE, LATER);
    const notice = (result: ReturnType<typeof parseDhlink>) => result.events!.find((event) => event.description === label);
    // After the warehouse took the parcel in, the label moves nothing and names no place the parcel has been.
    const full = withLabel((rows) => rows);
    expect(notice(full)).toMatchObject({ stage: 'accepted', stage_source: 'none' });
    expect(notice(full)).not.toHaveProperty('location');
    expect(full.current_stage).toBe('delivered');
    // Newest, it leaves the parcel at the warehouse's receipt, and the shared reading of late registrations leaves it alone.
    const early = withLabel((rows) => rows.slice(-3), 2);
    expect(early).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map' });
    expect(readLateRegistrations(early).events!.find((event) => event.description === label)).toMatchObject({ stage: 'accepted', stage_source: 'none' });
    expect(statusMapAnswer({ carrier: 'dhlink', providerCode: null, description: label })).toMatchObject({ kind: 'intentional_gap' });
  });

  it('reads the delivery a relayed round promises while it is the current scan on the destination’s clock', () => {
    expect(parseDhlink(fixture('usps-relayed'), LINE, LATER).expected_delivery).toBeNull();
    // On the round: the attempt and the delivery after it are not in yet.
    const onRound = (change: (rows: Row[]) => void = () => {}) => parseDhlink(changed('usps-relayed', (parcel) => {
      parcel.state = 2;
      parcel.trackinfoList.splice(0, 4);
      change(parcel.trackinfoList);
    }), LINE, LATER);
    expect(onRound()).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-01-24' });
    expect(onRound((rows) => rows.slice(0, 2).forEach((row) => {
      row.info = String(row.info).replace('by 7:40pm', 'Between 11:15am and 1:15pm');
    })).expected_delivery).toBe('2026-01-24 11:15–13:15');
    // A round without a promise, or one on a clock that could be Beijing's, gives none.
    expect(onRound((rows) => rows.slice(0, 2).forEach((row) => {
      row.info = String(row.info).replace(', Expected Delivery by 7:40pm', '');
    })).expected_delivery).toBeNull();
    expect(onRound((rows) => rows.slice(0, 2).forEach((row) => { row.place = '.'; row.info = 'Out for Delivery, Expected Delivery by 7:40pm'; })))
      .toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: null });
  });

  it('keeps the contact details, signatures and British or Canadian postcodes of a relayed row', () => {
    const result = parseDhlink(changed('postal-delivered', (parcel) => {
      Object.assign(parcel.trackinfoList[0]!, { info: '【GB】已妥投，签收人：示例', place: 'SAMPLEBURY ZZ9 9ZZ' });
      Object.assign(parcel.trackinfoList[1]!, { info: 'Delivered, signed for by SAMPLE NAME' });
      Object.assign(parcel.trackinfoList[2]!, { info: 'Scheduled for Delivery SAMPLETOWN Z9Z 9Z9, tel: 99 9999 9999' });
      Object.assign(parcel.trackinfoList[8]!, { info: 'Handed over to Airlines at the airport hotel: gate 9' });
    }), POSTAL, LATER);
    expect(result.events!.slice(0, 2).map((event) => [event.description, event.stage, event.location ?? null])).toEqual([
      ['Delivered, signed for by SAMPLE NAME', 'delivered', null],
      ['Scheduled for Delivery SAMPLETOWN Z9Z 9Z9, tel: 99 9999 9999', 'out_for_delivery', null],
    ]);
    expect(result.signed_by).toBe('SAMPLE NAME');
    expect(result.events![4]!.description).toBe('Handed over to Airlines at the airport hotel: gate 9');
    // A signature only the scan's other row gives follows the words shown.
    const pooled = parseDhlink(changed('postal-delivered', (parcel) => {
      Object.assign(parcel.trackinfoList[0]!, { info: '【GB】已妥投，签收人：示例' });
    }), POSTAL, LATER);
    expect(pooled).toMatchObject({ signed_by: '示例' });
    expect(pooled.events![0]).toMatchObject({ description: 'Shipment has delivered (签收人：示例)', stage: 'delivered' });
    // The stage of a stored row is read from the words before the details.
    for (const description of ['【GB】已妥投，签收人：示例', 'Out for delivery, tel: 99 9999 9999']) {
      expect(statusMapAnswer({ carrier: 'dhlink', providerCode: null, description })).toMatchObject({ stage: description.startsWith('Out') ? 'out_for_delivery' : 'delivered' });
    }
    // A row stored without the details is the scan read with them, on another clock too.
    const scan = { sourceCarrierId: 'dhlink', stage: 'delivered', providerCode: '', location: 'SAMPLEVILLE, NY, 99901, US', description: 'SAMPLEVILLE, NY, US 99901, Delivered, signed by SAMPLE NAME' };
    expect(sameInstantIdentityPolicy.matches!(scan, { ...scan, location: 'SAMPLEVILLE, NY, US', description: 'SAMPLEVILLE, NY, US, Delivered' })).toBe(true);
    expect(sameInstantIdentityPolicy.matches!(scan, { ...scan, location: 'EXAMPLETON, NJ', description: 'SAMPLEVILLE, NY, US, Delivered' })).toBe(false);
    // The Chinese row without a better English twin.
    const chinese = parseDhlink(changed('postal-delivered', (parcel) => {
      parcel.trackinfoList.splice(1, 1);
      Object.assign(parcel.trackinfoList[0]!, { info: '【GB】已妥投，签收人：示例', place: 'SAMPLEBURY ZZ9 9ZZ' });
    }), POSTAL, LATER);
    expect(chinese.events![0]).toMatchObject({ description: '【GB】已妥投，签收人：示例', stage: 'delivered', location: 'SAMPLEBURY, ZZ9 9ZZ' });
    expect(chinese.signed_by).toBe('示例');
    expect(chinese).not.toHaveProperty('receiver_name');
    expect(parseDhlink(changed('postal-delivered', (parcel) => {
      Object.assign(parcel.trackinfoList[0]!, { info: '【GB】已妥投，收件人：示例，电话：99999' });
    }), POSTAL, LATER)).toMatchObject({ receiver_name: '示例' });
  });

  it('places a scan’s clock by when DHLink recorded it, and leaves it a wall clock when either zone fits', () => {
    const row = (trackTime: string, createDate: string | null, place: string, info: string) => ({ trackTime, createDate, place, info, nodeCode: null, nodeName: null });
    const relayed = (rows: Row[], destination = 'US', lastTurnNo: string | null = null) => parseDhlink(changed('swiftx-at-warehouse', (parcel) => {
      parcel.destCountryCode = destination;
      parcel.lastTurnNo = lastTurnNo;
      parcel.trackinfoList = rows;
    }), WAREHOUSE, LATER);
    // A line provider's relayed scans, recorded within minutes: a US clock would still be ahead of the record.
    const line = relayed([
      row('2026-03-10 09:12:00', '2026-03-10 09:40:05', 'LA_SBA Warehouse, US', 'Out for delivery'),
      row('2026-03-09 21:30:00', '2026-03-10 14:00:00', 'LAX HUB, US', 'Arrived at destination hub'),
    ]);
    expect(line).toMatchObject({ last_update: '2026-03-10T09:12:00+08:00', status: 'out_for_delivery' });
    expect(line.last_update_local).toBeUndefined();
    // Recorded 16½ hours after its clock: Beijing or New York could both be its time.
    expect(line.events![1]).toMatchObject({ local_time: '2026-03-09T21:30:00', location: 'LAX HUB, US' });
    // GOFO's and SwiftX's relayed scans are on Beijing time however late DHLink records them, a state's office too,
    // but GOFO's label, which GOFO dates on Pacific time.
    const late = [row('2026-03-09 21:30:00', '2026-03-11 14:00:00', 'SAMPLEVILLE, GA 99901', 'Arrived at GOFO Regional Hub'),
      row('2026-03-09 05:00:00', '2026-03-11 14:00:00', 'none', 'Shipping Label Created')];
    for (const [lastTurnNo, label] of [['GFUS99000000000001', '2026-03-09T05:00:00-07:00'], ['SWX990000000000000001', '2026-03-09T05:00:00+08:00']]) {
      expect(timeline(relayed(late, 'US', lastTurnNo).events), lastTurnNo).toEqual([
        ['2026-03-09T21:30:00+08:00', null, 'in_transit', 'SAMPLEVILLE, GA, 99901'], [label, null, 'registered', null]]);
    }
    // A GOFO line has two feeds of GOFO's scans. The one that writes no space before the state, or no state, keeps
    // GOFO's digits, on the station's clock or the state's, and so do its scans without a place after the first of
    // them, by the station row nearest them. DHLink's own rows before stay on Beijing time.
    const gofo = [row('2026-03-10 22:47:13', '2026-03-11 14:00:00', 'Detroit,MI,US', 'Departed GOFO Regional Hub'),
      row('2026-03-10 22:30:02', '2026-03-11 14:00:00', 'none', 'Loaded on Vehicle'),
      row('2026-03-10 10:56:40', '2026-03-11 14:00:00', 'Melrose Park,US', 'Departed GOFO Regional Hub'),
      row('2026-03-10 10:20:00', '2026-03-11 14:00:00', 'none', 'Customs import clearance completed')];
    const gofoTimes = (rows: Row[]) => timeline(relayed(rows, 'US', 'GFUS99000000000001').events).map(([time, , , place]) => [time, place]);
    expect(gofoTimes(gofo)).toEqual([
      ['2026-03-10T22:47:13-04:00', 'Detroit, MI, US'], ['2026-03-10T22:30:02-04:00', null], ['2026-03-10T10:56:40-05:00', 'Melrose Park, US'],
      ['2026-03-10T10:20:00+08:00', null]]);
    expect(gofoTimes([row('2026-03-10 09:00:00', '2026-03-11 14:00:00', 'Sampleville,GA,US', 'Out for Delivery')])).toEqual([
      ['2026-03-10T09:00:00-04:00', 'Sampleville, GA, US']]);
    // The one that writes a space before the state is on Beijing's clock, once a row was recorded before its town's
    // clock struck. With none so early, it is the line's only feed, on its towns' clocks.
    const spaced = gofo.map((scan) => ({ ...scan, place: String(scan.place).replace(/^Detroit,MI|^Melrose Park/, (town) => (town === 'Detroit,MI'
      ? 'Detroit, MI' : 'Melrose Park, IL')) }));
    expect(gofoTimes([{ ...spaced[0]!, createDate: '2026-03-11 01:10:00' }, ...spaced.slice(1)]).map(([time]) => time)).toEqual([
      '2026-03-10T22:47:13+08:00', '2026-03-10T22:30:02+08:00', '2026-03-10T10:56:40+08:00', '2026-03-10T10:20:00+08:00']);
    expect(gofoTimes(spaced)).toEqual([['2026-03-10T22:47:13-04:00', 'Detroit, MI, US'], ['2026-03-10T22:30:02-04:00', null],
      ['2026-03-10T10:56:40-05:00', 'Melrose Park, IL, US'], ['2026-03-10T10:20:00+08:00', null]]);
    // That feed words GOFO's truck to the next hub as the round, which starts at the delivery station.
    const trucks = relayed([row('2026-03-10 07:40:00', '2026-03-11 14:00:00', 'Sampleville, GA,US', 'Out for delivery'),
      row('2026-03-10 07:10:00', '2026-03-11 14:00:00', 'Sampleville, GA,US', 'Arrived at GOFO Delivery Station'),
      row('2026-03-10 04:20:00', '2026-03-11 14:00:00', 'Sampleville, GA,US', 'Out for delivery'),
      row('2026-03-09 21:30:00', '2026-03-11 14:00:00', 'Sampletown, GA,US', 'Departed GOFO Regional Hub')], 'US', 'GFUS99000000000001').events!;
    expect([trucks[0], trucks[2]]).toMatchObject([{ description: 'Out for delivery' },
      { description: 'In Transit to Next Facility', original_description: 'Out for delivery' }]);
    const truck = { providerCode: '', stage: 'in_transit', description: 'Out for delivery', location: trucks[2]!.location! };
    expect(sameInstantIdentityPolicy.matches!({ ...truck, description: trucks[2]!.description! }, truck)).toBe(true);
    expect(sameInstantIdentityPolicy.matches!({ ...truck, description: trucks[2]!.description! }, { ...truck, location: 'Sampletown, GA, US' })).toBe(false);
    expect(timeline(trucks)
      .map(([time, , stage]) => [time, stage])).toEqual([['2026-03-10T07:40:00-04:00', 'out_for_delivery'], ['2026-03-10T07:10:00-04:00', 'in_transit'],
      ['2026-03-10T04:20:00-04:00', 'in_transit'], ['2026-03-09T21:30:00-04:00', 'in_transit']]);
    // One scan from both feeds is one row, and the rows are in the order of their instants. DHLink's pending delivery
    // gives way to GOFO's own words for the same scan, at its fuller place.
    const both = [row('2026-03-11 02:00:00', '2026-03-11 03:10:00', 'Sampleville, GA,US', 'Departed GOFO Regional Hub'),
      { ...row('2026-03-10 23:30:00', '2026-03-12 14:00:00', 'Sampleville, GA,US', 'Out for delivery'), nodeCode: 'DE002', nodeName: 'Pending delivery' },
      row('2026-03-10 14:00:00', '2026-03-12 14:00:00', 'Sampleville,GA,US', 'Departed GOFO Regional Hub'),
      row('2026-03-10 11:30:00', '2026-03-12 14:00:00', 'Sampleville,GA,US', 'In Transit to Next Facility'),
      row('2026-03-10 20:00:00', '2026-03-12 14:00:00', 'none', 'Customs import clearance completed')];
    expect(timeline(relayed(both, 'US', 'GFUS99000000000001').events)).toEqual([
      ['2026-03-11T02:00:00+08:00', null, 'in_transit', 'Sampleville, GA, US'], ['2026-03-10T11:30:00-04:00', null, 'in_transit', 'Sampleville, GA, US'],
      ['2026-03-10T20:00:00+08:00', null, 'in_transit', null]]);
    // The landing is on its airport's clock, whose town the line cuts or leaves without its state.
    expect(gofoTimes([row('2026-03-10 13:00:00', '2026-03-12 14:00:00', 'FRANKLIN PARK,US', 'Package arrived at destination country'),
      row('2026-03-10 12:00:00', '2026-03-12 14:00:00', 'Chicago,US', 'Package arrived at destination country'),
      row('2026-03-10 10:00:00', '2026-03-12 14:00:00', 'York,US', 'Package arrived at destination country')])).toEqual([
      ['2026-03-10T13:00:00-05:00', 'Franklin Park, IL, US'], ['2026-03-10T12:00:00-05:00', 'Chicago, US'], ['2026-03-10T10:00:00-04:00', 'New York, US']]);
    // A town whose clock is not known keeps its wall clock, but for a row recorded before any US clock had struck.
    const unknown = row('2026-03-10 09:00:00', '2026-03-12 14:00:00', 'Sampleville,US', 'Out for Delivery');
    expect(relayed([unknown], 'US', 'GFUS99000000000001')).toMatchObject({ last_update: null, last_update_local: '2026-03-10T09:00:00' });
    expect(relayed([{ ...unknown, createDate: '2026-03-10 10:00:00' }], 'US', 'GFUS99000000000001').last_update).toBe('2026-03-10T09:00:00+08:00');
    // A station's clock that has not struck by the record is not the scan's.
    expect(relayed([{ ...gofo[0]!, createDate: '2026-03-10 23:00:00' }], 'US', 'GFUS99000000000001').last_update).toBe('2026-03-10T22:47:13+08:00');
    // YWE's scans, which DHLink writes at the state alone, and its own rows of the line are on Beijing time.
    expect(timeline(relayed([row('2026-03-10 12:50:03', '2026-03-12 14:00:00', 'IL, US,US', 'Parcel received by ORD01.'),
      row('2026-03-10 01:14:50', '2026-03-12 14:00:00', 'US,US', 'Package picked up by last-mile carrier')], 'US', 'YWE10000000000007').events)).toEqual([
      ['2026-03-10T12:50:03+08:00', null, 'in_transit', null], ['2026-03-10T01:14:50+08:00', null, 'in_transit', null]]);
    // SwiftX's copy of a scan DHLink records on Beijing time, on its Chicago clock, is the same scan.
    const hub = [row('2026-03-10 16:10:56', '2026-03-10 16:11:30', 'SAMPLE HUB, US', 'Arrived at Origin Hub'),
      row('2026-03-10 03:10:56', '2026-03-10 16:12:00', 'SAMPLEVILLE, US', 'Arrived at Origin Hub'),
      row('2026-03-10 05:10:56', '2026-03-10 16:12:00', 'SAMPLEVILLE, US', 'Arrived at Origin Hub')];
    expect(timeline(relayed(hub, 'US', 'SWX990000000000000001').events)).toEqual([
      ['2026-03-10T16:10:56+08:00', null, 'in_transit', 'SAMPLE HUB, US'], ['2026-03-10T05:10:56+08:00', null, 'in_transit', 'SAMPLEVILLE, US']]);
    // Elsewhere it is not.
    expect(relayed(hub, 'GB', 'SWX990000000000000001').events).toHaveLength(3);
    // A hub scan in another state is another scan, though its Chicago clock is the Beijing row's instant.
    const states = [row('2026-03-10 16:10:56', '2026-03-10 16:11:30', 'SAMPLE CITY, NY, US', 'Arrived at Origin Hub'),
      row('2026-03-10 03:10:56', '2026-03-10 16:12:00', 'SAMPLEVILLE, IL, US', 'Arrived at Origin Hub')];
    expect(timeline(relayed(states, 'US', 'SWX990000000000000001').events).map(([, , , place]) => place))
      .toEqual(['SAMPLE CITY, NY, US', 'SAMPLEVILLE, IL, US']);
    // In one state, the town's row is still the hub row's copy.
    expect(relayed([states[0]!, { ...states[1]!, place: 'SAMPLEVILLE, NY, US' }], 'US', 'SWX990000000000000001').events).toHaveLength(1);
    // Without a known partner, a partner's US-clock copy of DHLink's pickup row, recorded on Beijing time, is the same scan.
    const relayedPickup = [{ ...row('2026-03-11 02:57:21', '2026-03-11 02:58:00', 'none', 'Package picked up by last-mile carrier'),
      nodeCode: 'TQ001', nodeName: 'Last mile pickup' }, row('2026-03-10 13:57:21', '2026-03-11 10:00:00', 'none', 'Package picked up by last-mile carrier')];
    expect(timeline(relayed(relayedPickup).events)).toEqual([['2026-03-11T02:57:21+08:00', 'TQ001', 'in_transit', null]]);
    // A row whose clock is not known to be Beijing's has no copy.
    expect(relayed([relayedPickup[1]!, row('2026-03-10 14:57:21', '2026-03-11 10:00:00', 'none', 'Package picked up by last-mile carrier')])
      .events).toHaveLength(2);
    // DHLink's pickup node on a GOFO line is GOFO's hub scan, on the clock its town's writing tells.
    const pickup = (place: string, createDate = '2026-03-11 07:19:00') => ({ ...row('2026-03-10 11:38:05', createDate, place,
      'Package picked up by last-mile carrier'), nodeCode: 'TQ001', nodeName: 'Last mile pickup' });
    const cleared = row('2026-03-10 13:55:22', '2026-03-11 10:02:00', 'none', 'Customs import clearance completed, awaiting pickup by local carrier');
    expect(timeline(relayed([cleared, pickup('SAMPLEVILLE,IL,US')], 'US', 'GFUS99000000000001').events)).toEqual([
      ['2026-03-10T11:38:05-05:00', 'TQ001', 'in_transit', 'SAMPLEVILLE, IL, US'], ['2026-03-10T13:55:22+08:00', null, 'in_transit', null]]);
    expect(relayed([pickup('SAMPLEVILLE, IL,US', '2026-03-10 14:00:00')], 'US', 'GFUS99000000000001').last_update).toBe('2026-03-10T11:38:05+08:00');
    // A state split between zones leaves the wall clock, and a pickup recorded before its hub's clock struck is on Beijing time.
    expect(relayed([pickup('SAMPLEVILLE,IN,US')], 'US', 'GFUS99000000000001'))
      .toMatchObject({ last_update: null, last_update_local: '2026-03-10T11:38:05' });
    expect(relayed([pickup('SAMPLEVILLE,IL,US', '2026-03-10 11:40:00')], 'US', 'GFUS99000000000001').last_update).toBe('2026-03-10T11:38:05+08:00');
    // A pickup naming no hub, and SwiftX's, are on Beijing time. With no partner known, the hub's state gives the clock.
    expect(relayed([pickup('none')], 'US', 'GFUS99000000000001').last_update).toBe('2026-03-10T11:38:05+08:00');
    expect(relayed([pickup('SAMPLEVILLE,IL,US')], 'US', 'SWX990000000000000001').last_update).toBe('2026-03-10T11:38:05+08:00');
    expect(relayed([pickup('SAMPLEVILLE, IL, US')]).last_update).toBe('2026-03-10T11:38:05-05:00');
    // A scan recorded before even Beijing's reading of its clock is no Beijing clock.
    expect(relayed([row('2026-03-10 18:00:00', '2026-03-10 15:00:00', 'none', 'Delivered')], 'US', 'GFUS99000000000001').last_update).toBeNull();
    // Without such a partner, the office's state gives the clock.
    expect(relayed(late, 'US', '06190000000001').events![0]!.time).toBe('2026-03-09T21:30:00-04:00');
    // A post office's state, recorded before its clock could strike there: not the state's time.
    expect(relayed([row('2026-03-10 09:12:00', '2026-03-10 09:40:05', 'SAMPLEVILLE, CA 99901', 'Arrived at Post Office')]).last_update)
      .toBe('2026-03-10T09:12:00+08:00');
    // USPS's office named only in the wording.
    expect(relayed([row('2026-03-10 06:10:00', '2026-03-11 02:00:00', 'SAMPLETOWN', 'Out for Delivery SAMPLETOWN GA 99901')]).last_update)
      .toBe('2026-03-10T06:10:00-04:00');
    // A state split between zones does not tell the clock.
    expect(relayed([row('2026-03-10 06:10:00', '2026-03-11 02:00:00', 'SAMPLETOWN', 'Out for Delivery SAMPLETOWN TN 99901')]).last_update).toBeNull();
    // A single-zone destination's clock, and a row recorded too soon for it.
    expect(relayed([row('2026-03-10 18:00:00', '2026-03-11 03:30:00', 'none', 'Delivered')], 'GB')).toMatchObject({ last_update: null, last_update_local: '2026-03-10T18:00:00' });
    expect(relayed([row('2026-03-10 18:00:00', '2026-03-10 18:20:00', 'none', 'Delivered')], 'GB').last_update).toBe('2026-03-10T18:00:00+08:00');
    // DHLink's UK is Britain.
    expect(relayed([row('2026-03-10 18:00:00', '2026-03-10 18:20:00', 'none', 'Delivered')], 'UK'))
      .toMatchObject({ last_update: '2026-03-10T18:00:00+08:00', destination_country: 'GB' });
    // A destination keeping several zones: a row recorded before even its easternmost reading, Newfoundland's,
    // is on Beijing time, though its place names only the country, which is the parcel's and left out.
    const exported = (createDate: string) => relayed([{ ...row('2026-03-10 21:04:00', createDate, 'Canada', 'Package handed over to airline'),
      nodeCode: 'JH001', nodeName: 'Handed over to airline' }], 'CA');
    expect(exported('2026-03-10 21:04:30').events![0]).toMatchObject({ time: '2026-03-10T21:04:00+08:00' });
    expect(exported('2026-03-10 21:04:30').events![0]).not.toHaveProperty('location');
    expect(exported('2026-03-11 08:00:00')).toMatchObject({ last_update: null, last_update_local: '2026-03-10T21:04:00' });
    // Without the record, only a place settles a clock, and only up to the read.
    expect(relayed([row('2026-03-10 18:00:00', null, 'none', 'Delivered')], 'GB').last_update).toBeNull();
    expect(relayed([row('2026-03-10 18:00:00', null, '示例市', '已出库')]).last_update).toBe('2026-03-10T18:00:00+08:00');
    // A place in China whose clock is after its record is no Beijing clock.
    expect(relayed([row('2026-03-10 18:00:00', '2026-03-10 15:00:00', '示例市', '已出库')]).last_update).toBeNull();
    // A Chinese city in Latin letters with the destination's code appended is in China.
    const warehouse = relayed([row('2026-03-10 18:00:00', '2026-03-10 18:05:00', 'SHENZHEN, US', 'Package departed from the warehouse'),
      row('2026-03-10 09:00:00', '2026-03-10 18:05:00', 'shen zhen', 'Package received & scanned at warehouse'),
      row('2026-03-10 08:00:00', '2026-03-10 18:05:00', 'SAMPLEVILLE, US', 'Package received & scanned at warehouse')]);
    expect(timeline(warehouse.events)).toEqual([['2026-03-10T18:00:00+08:00', null, 'in_transit', 'SHENZHEN'],
      ['2026-03-10T09:00:00+08:00', null, 'accepted', 'shen zhen'], ['2026-03-10T08:00:00+08:00', null, 'accepted', 'SAMPLEVILLE, US']]);
    // A relayed label row's "SYSTEM" names no place.
    expect(relayed([row('2026-03-10 07:00:00', '2026-03-10 18:05:00', 'SYSTEM, US', 'Shipping Label Created')]).events![0])
      .toMatchObject({ description: 'Shipping Label Created', stage: 'registered' });
    expect(relayed([row('2026-03-10 07:00:00', '2026-03-10 18:05:00', 'SYSTEM, US', 'Shipping Label Created')]).events![0]).not.toHaveProperty('location');
    // Nor does a forwarder's name a warehouse writes as its place, which leaves only the destination's code.
    const forwarded = relayed([{ ...row('2026-03-10 18:00:00', '2026-03-10 18:05:00', 'SAMPLEEXP, US', 'Package departed from the warehouse'), nodeCode: 'WH011' },
      row('2026-03-10 09:00:00', '2026-03-10 18:05:00', 'Sample Logistics, SHENZHEN, US', 'Package received & scanned at warehouse')]);
    expect(timeline(forwarded.events)).toEqual([['2026-03-10T18:00:00+08:00', 'WH011', 'in_transit', null],
      ['2026-03-10T09:00:00+08:00', null, 'accepted', 'SHENZHEN']]);
    // So is an airport in China by its code, the departure read on Beijing time a day after the destination's clocks
    // struck it. A code abroad keeps the country after it.
    const departed = (place: string) => relayed([row('2026-03-10 09:41:57', '2026-03-11 08:00:00', place, 'Departed from origin airport')]).events![0];
    expect(departed('PVG, US')).toMatchObject({ time: '2026-03-10T09:41:57+08:00', location: 'PVG' });
    expect(departed('LAX, US')).toMatchObject({ location: 'LAX, US' });
  });

  it('keeps Beijing time for a row without a place between two rows placed in China', () => {
    const row = (trackTime: string, place: string, info: string) => ({ trackTime, createDate: '2026-03-11 16:54:00', place, info, nodeCode: null, nodeName: null });
    const read = (rows: Row[]) => parseDhlink(changed('swiftx-at-warehouse', (parcel) => {
      parcel.destCountryCode = 'FR';
      parcel.lastTurnNo = null;
      parcel.trackinfoList = rows;
    }), WAREHOUSE, LATER);
    const bagged = row('2026-03-11 01:53:00', '', 'Warehouse scanned & bagged');
    const received = row('2026-03-11 09:32:00', 'SHENZHEN, CN', 'Airline Received');
    const dispatched = row('2026-03-10 21:35:00', 'SHENZHEN', 'Package departed from the warehouse');
    // Recorded hours after it: Paris or Beijing could be its time, but the parcel is still in China.
    expect(read([received, bagged, dispatched]).events![1]).toMatchObject({ time: '2026-03-11T01:53:00+08:00', description: 'Warehouse scanned & bagged' });
    // Without a row in China after it, the parcel may have left: either clock could be the row's.
    expect(read([bagged, dispatched]).events![0]).toMatchObject({ local_time: '2026-03-11T01:53:00' });
    expect(read([row('2026-03-11 09:32:00', 'PARIS, FR', 'Package arrived at destination country'), bagged, dispatched]).events![1])
      .toMatchObject({ local_time: '2026-03-11T01:53:00' });
  });

  it('reads the landing of a line’s air freight on Beijing’s clock, at Amsterdam’s airport or without a place', () => {
    const row = (trackTime: string, place: string, info: string, nodeCode: string | null = null) =>
      ({ trackTime, createDate: '2026-03-12 14:00:00', place, info, nodeCode, nodeName: nodeCode && 'Node' });
    const read = (destCountryCode: string, rows: Row[]) => parseDhlink(changed('swiftx-at-warehouse', (parcel) => {
      Object.assign(parcel, { destCountryCode, lastTurnNo: null, trackinfoList: rows });
    }), WAREHOUSE, LATER).events!.map((event) => event.time ?? event.local_time);
    const freight = (place: string) => [row('2026-03-11 02:10:00', '', 'Arrived at sorting center'), row('2026-03-10 21:14:00', place, 'Package picked up by last-mile carrier', 'TQ001'),
      row('2026-03-10 11:20:00', place, 'Picked up at destination airport'), row('2026-03-10 00:16:00', place, 'Package arrived at destination country', 'AD001')];
    const waybill = row('2026-03-08 11:04:00', 'SHA', 'MAWB Received');
    // Recorded a day later, when the destination's clock had struck too. The partner's scan after them can be on either clock.
    for (const [country, place] of [['US', ''], ['IT', 'AMS, IT']] as const) {
      expect(read(country, [...freight(place), waybill]), country).toEqual(['2026-03-11T02:10:00', '2026-03-10T21:14:00+08:00', '2026-03-10T11:20:00+08:00',
        '2026-03-10T00:16:00+08:00', '2026-03-08T11:04:00+08:00']);
    }
    // A landing in a town is on its clock, and one of another feed on either.
    expect(read('US', [row('2026-03-10 02:16:00', 'Chicago,US', 'Package arrived at destination country', 'AD001'), waybill])[0]).toBe('2026-03-10T02:16:00');
    expect(read('US', freight('')).at(-1)).toBe('2026-03-10T00:16:00');
  });

  it('keeps one row of a US partner’s scan relayed on its hub’s clock and again on UTC, on the hub’s clock', () => {
    const row = (trackTime: string, createDate: string, info: string) => ({ trackTime, createDate, place: 'none', info, nodeCode: null, nodeName: null });
    const relayed = (rows: Row[], destination = 'US') => parseDhlink(changed('swiftx-at-warehouse', (parcel) => {
      parcel.destCountryCode = destination;
      parcel.lastTurnNo = null;
      parcel.trackinfoList = rows;
    }), WAREHOUSE, LATER);
    const conversions = vi.spyOn(DateTime, 'fromISO');
    try {
      const rows = Array.from({ length: 30 }, (_, i) => row('2026-03-03 10:00:' + String(i).padStart(2, '0'),
        '2026-03-05 10:00:00', 'Parcel processed.'));
      expect(relayed(rows).events).toHaveLength(rows.length);
      expect(conversions.mock.calls.length).toBeLessThan(30 * rows.length);
    } finally { conversions.mockRestore(); }
    const twins = [
      row('2026-03-05 17:04:05', '2026-03-06 08:30:26', 'Sampletown IL, Parcel scanned and in transit.'),
      row('2026-03-04 04:10:08', '2026-03-04 21:27:15', 'Parcel received at UniUni Sorting Hub.'),
      row('2026-03-03 22:43:50', '2026-03-04 21:27:15', 'Out for delivery'),
      row('2026-03-03 22:10:08', '2026-03-04 15:28:45', 'Sampletown IL, Parcel received at UniUni Sorting Hub.'),
      row('2026-03-03 16:43:50', '2026-03-04 07:48:55', 'Out for delivery'),
    ];
    // The UTC copies go; the scans keep Chicago's clock, and a scan whose copy has not come stays a wall clock.
    expect(timeline(relayed(twins).events)).toEqual([
      ['2026-03-05T17:04:05', null, 'in_transit', null],
      ['2026-03-03T22:10:08-06:00', null, 'in_transit', null],
      ['2026-03-03T16:43:50-06:00', null, 'out_for_delivery', null],
    ]);
    const processed = (stamp: string, place: string) => ({ ...row(stamp, '2026-03-05 10:00:00', 'Parcel processed.'), place });
    expect(relayed([processed('2026-03-03 10:00:00', 'Chicago IL'), processed('2026-03-03 16:00:00', 'Springfield IL')]).events)
      .toHaveLength(2);
    // A copy recorded before its UTC reading, another second, or another destination: two scans.
    const early = [twins[3]!, { ...twins[1]!, createDate: '2026-03-04 10:00:00' }];
    expect(relayed(early).events).toHaveLength(2);
    expect(relayed([twins[3]!, { ...twins[1]!, trackTime: '2026-03-04 04:10:09' }]).events).toHaveLength(2);
    expect(relayed([twins[3]!, twins[1]!]).events).toHaveLength(1);
    expect(relayed([twins[3]!, twins[1]!], 'GB').events).toHaveLength(2);
  });

  it('leaves a US partner’s town and state to the place when its wording starts with them too', () => {
    const row = (place: string, info: string) => ({ trackTime: '2026-03-06 08:24:48', createDate: '2026-03-06 22:00:00', place, info, nodeCode: null, nodeName: null });
    const relayed = (rows: Row[]) => parseDhlink(changed('swiftx-at-warehouse', (parcel) => {
      parcel.destCountryCode = 'US';
      parcel.lastTurnNo = null;
      parcel.trackinfoList = rows;
    }), WAREHOUSE, LATER).events![0];
    expect(relayed([row('Sampletown IL, US', 'Sampletown IL, Parcel processed.')]))
      .toMatchObject({ description: 'Parcel processed.', location: 'Sampletown IL, US', stage: 'in_transit', stage_source: 'carrier_map' });
    // Without the town in its place, or with another, the wording keeps it.
    expect(relayed([row('none', 'Sampletown IL, Parcel processed.')])).toMatchObject({ description: 'Sampletown IL, Parcel processed.', stage: 'in_transit' });
    expect(relayed([row('Othertown IL, US', 'Sampletown IL, Parcel processed.')])?.description).toBe('Sampletown IL, Parcel processed.');
  });

  it('reads the rows of Pactic, the Hungarian platform a line to Bulgaria goes through, on Budapest’s clock', () => {
    const row = (trackTime: string, createDate: string, info: string) => ({ trackTime, createDate, place: 'none', info, nodeCode: null, nodeName: null });
    const parcel = parseDhlink(changed('swiftx-at-warehouse', (reply) => {
      reply.destCountryCode = 'BG';
      reply.lastTurnNo = null;
      reply.trackinfoList = [
        row('2026-03-05 09:40:00', '2026-03-05 17:00:00', 'Shipment arrived to sorting centre / Shipment in the sorting centre'),
        row('2026-03-04 12:58:00', '2026-03-04 20:30:00', 'Linehaul Transit; Parcel has entered the Linehaul network.'),
        row('2026-03-04 12:22:00', '2026-03-04 20:30:00', 'Arrived to HU HUB'),
        row('2026-02-28 23:01:01', '2026-03-01 08:00:00', 'Data Received; Data transferred and received by carrier'),
      ];
    }), WAREHOUSE, LATER);
    // Sofia's clock would put the hub an hour early; the sorting centre, which names no country, keeps its wall clock.
    expect(parcel.events!.map((event) => event.time ?? event.local_time)).toEqual([
      '2026-03-05T09:40:00', '2026-03-04T12:58:00+01:00', '2026-03-04T12:22:00+01:00', '2026-02-28T23:01:01+01:00',
    ]);
  });

  it('drops the row’s own clock from the end of a node’s wording, and keeps any other', () => {
    const worded = (info: string) => parseDhlink(changed('postal-delivered', (parcel) => {
      parcel.trackinfoList[1]!.info = info;
    }), POSTAL, LATER).last_status_text;
    expect(worded('Shipment has delivered at 2026-02-20 15:10:00')).toBe('Shipment has delivered');
    expect(worded('Shipment has delivered at 2026-02-19 15:10:00')).toBe('Shipment has delivered at 2026-02-19 15:10:00');
  });

  it('holds back rows written ahead of the read, whatever their zone', () => {
    // Read before the flight's arrival at its earliest, UTC+14.
    const result = parseDhlink(fixture('usps-relayed'), LINE, Date.parse('2026-01-16T06:30:00Z'));
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Flight arrival', last_update_local: '2026-01-16T20:20:00' });
    // DHLink's delivered count is not read over rows still to come.
    expect(result.status).toBe('in_transit');
    expect(result.events).toHaveLength(6);
    expect(() => parseDhlink(fixture('usps-relayed'), LINE, Date.parse('2026-01-03T00:00:00Z'))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('drops the flight DHLink books the parcel on, which it writes before the flight', () => {
    const whole = parseDhlink(fixture('usps-relayed'), LINE, LATER);
    for (const wording of ['预计配载航班1月13日,Expected flight on January 13th', '预计配载航班时间：01-13；Estimated loading flight time:01-13']) {
      const booked = parseDhlink(changed('usps-relayed', (parcel) => {
        for (const row of parcel.trackinfoList.slice(18, 20)) row.info = wording;
      }), LINE, LATER);
      expect(booked.events).toHaveLength(whole.events!.length - 1);
      expect(booked.events!.some((event) => /预计配载航班|flight (?:on|time)/i.test(event.description ?? ''))).toBe(false);
    }
  });

  it('drops a row without words, only a clock in brackets or the empty label for its Chinese', () => {
    const whole = parseDhlink(fixture('usps-relayed'), LINE, LATER);
    for (const info of ['(13:05)', '(中文:)']) {
      const blank = parseDhlink(changed('usps-relayed', (parcel) => {
        parcel.trackinfoList.unshift({ ...parcel.trackinfoList[0]!, info, trackTime: '2026-01-25 09:00:00', createDate: '2026-01-26 09:00:00', nodeCode: null, nodeName: null });
      }), LINE, LATER);
      expect(blank, info).toEqual(whole);
    }
  });

  it('reads DHLink’s delivered count when the last feed’s wording says less', () => {
    const result = parseDhlink(changed('usps-relayed', (parcel) => { parcel.trackinfoList.splice(0, 2); }), LINE, LATER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'SAMPLEVILLE, NY 99901, No Access to Delivery Location' });
    const moving = parseDhlink(changed('usps-relayed', (parcel) => { parcel.state = 2; parcel.trackinfoList.splice(0, 2); }), LINE, LATER);
    expect(moving).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
  });

  it('hands over only through the table, with the whole number in the partner’s layout', () => {
    expect(DHLINK_LAST_LEGS.map((leg) => [leg.carrier, leg.number.source])).toEqual([['swiftx', '^SWX\\d{18}$'], ['gofo', '^GFUS\\d{14}$'], ['dpd', '^06[01]\\d{11}$'],
      ['usps', '^(?:9[1-5]\\d{20}|9[2-4]\\d{24})$'], ['ywe', '^YWE\\d{14}$'], ['gofo-nl', '^GFNL\\d{14}$'], ['sameday', '^1XL\\d{11}$'], ['canada-post', '^\\d{16}$'],
      ['poste-italiane', '^[139]C\\d{4}[A-Z]\\d{6}$'], ['poste-italiane', '^5P[A-Z0-9]{11}$'], ['gofo-it', '^GFIT\\d{14}$'], ['gofo-fr', '^GFFR\\d{14}$'],
      ['dhl', '^0034043[345]\\d{12}$'], ['ctt-express', '^00\\d{4}00\\d{14}$'], ['postnord', '^[A-Z]{2}\\d{9}SE$'],
      ['royal-mail', '^(?!E|CP|GI)[A-Z]{2}\\d{9}GB$']]);
    const handoff = (number: unknown) => {
      const result = parseDhlink(changed('swiftx-at-warehouse', (parcel) => { parcel.lastTurnNo = number; }), WAREHOUSE, LATER);
      return [result.delivery_carrier ?? null, result.delivery_tracking_number ?? null];
    };
    expect(handoff('swx 9900 0000 0000 0000 01')).toEqual(['swiftx', 'SWX990000000000000001']);
    expect(handoff('gfus 9900 0000 0000 01')).toEqual(['gofo', 'GFUS99000000000001']);
    expect(handoff('0619 0000 0000 01')).toEqual(['dpd', '06190000000001']);
    // USPS's barcode needs its check digit too.
    expect(handoff('9200 1900 0000 0000 0000 09')).toEqual(['usps', '9200190000000000000009']);
    const usps = parseDhlink(changed('swiftx-at-warehouse', (parcel) => { parcel.lastTurnNo = '9200190000000000000009'; }), WAREHOUSE, LATER);
    expect(deliveryHandoff('dhlink', WAREHOUSE, usps)).toEqual({ carrier: 'usps', number: '9200190000000000000009', basis: 'partner' });
    // So do YWE's and GOFO's Dutch numbers; Sameday's `1XL` ones carry none.
    expect(handoff('ywe 1000 0000 0000 07')).toEqual(['ywe', 'YWE10000000000007']);
    expect(handoff('gfnl 2632 1000 0000 07')).toEqual(['gofo-nl', 'GFNL26321000000007']);
    expect(handoff('1xl 1000 0000 001')).toEqual(['sameday', '1XL10000000001']);
    // Sixteen digits are Canada Post's only on a parcel bound for Canada, and with their check digit.
    const bound = (country: string, number: string) => {
      const result = parseDhlink(changed('swiftx-at-warehouse', (parcel) => { parcel.lastTurnNo = number; parcel.destCountryCode = country; }), WAREHOUSE, LATER);
      return [result.delivery_carrier ?? null, result.delivery_tracking_number ?? null];
    };
    expect(bound('CA', '7010000000000006')).toEqual(['canada-post', '7010000000000006']);
    expect(handoff('7010000000000006')).toEqual([null, null]);
    expect(bound('CA', '7010000000000007')).toEqual([null, null]);
    // Poste Italiane's codes are its own only on a parcel bound for Italy.
    expect(bound('IT', '9c 9999 j 999990')).toEqual(['poste-italiane', '9C9999J999990']);
    expect(bound('IT', '3C9999A999990')).toEqual(['poste-italiane', '3C9999A999990']);
    expect(handoff('9C9999J999990')).toEqual([null, null]);
    // So are its international codes, CTT Express's twenty-two digits on a parcel bound for Spain, DHL's shipping codes with
    // their check digit on one bound for Germany and the S10 numbers of PostNord and Royal Mail on ones bound for Sweden and Britain.
    for (const [country, number, partner] of [['IT', '5P73D99999990', 'poste-italiane'], ['ES', '0099990099999999999990', 'ctt-express'],
      ['DE', '00340435999999999992', 'dhl'], ['SE', 'UJ990000006SE', 'postnord'], ['UK', 'QP990000006GB', 'royal-mail']] as const) {
      expect(bound(country, number), number).toEqual([partner, number]);
      expect(bound('FR', number), number).toEqual([null, null]);
    }
    for (const [country, number] of [['DE', '00340435999999999993'], ['SE', 'UJ990000005SE'], ['UK', 'QP990000005GB'],
      // Parcelforce's.
      ['UK', 'EA990000006GB'], ['UK', 'CP990000006GB']] as const) expect(bound(country, number), number).toEqual([null, null]);
    // GOFO's Italian and French waybills need their check digit alone.
    expect(handoff('gfit 2632 1000 0000 07')).toEqual(['gofo-it', 'GFIT26321000000007']);
    expect(handoff('gffr 2632 1000 0000 07')).toEqual(['gofo-fr', 'GFFR26321000000007']);
    for (const number of ['2C9999J999990', '9C999J999990', '9C9999J99999', '9C9999JJ99999', '9X9999J999990']) expect(bound('IT', number), number).toEqual([null, null]);
    for (const number of ['06200000000001', '0600000000001', '060000000000001', 'SWX99000000000000001', 'SWX9900000000000000011', 'XSWX990000000000000001', '9400100000000000000001', '9200190000000000000008',
      '4201000192001900000000000000000009',
      'GFUS9900000000001', 'GFUS990000000000011', 'GF9900000000001', 'GFFR99000000000001', 'YWE10000000000008', 'GFNL26321000000008',
      'GFNL2632100000007', '1XL1000000001', '1XL100000000001', '1XA10000000001', WAREHOUSE, '', null]) {
      expect(handoff(number), String(number)).toEqual([null, null]);
    }
  });

  it('counts a parcel only when the number asked is its tracking number or DHLink number', () => {
    // The search also finds a parcel by its other numbers.
    expect(() => parseDhlink(fixture('swiftx-at-warehouse'), POSTAL, LATER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDhlink(changed('swiftx-at-warehouse', (parcel) => { parcel.trackno = null; parcel.logisticsNo = null; parcel.state = 2; }), WAREHOUSE, LATER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('rejects a changed reply', () => {
    for (const change of [
      (parcel: Parcel) => { parcel.trackinfoList[0]!.trackTime = '2026-03-02 15:51'; },
      (parcel: Parcel) => { parcel.trackinfoList[0]!.trackTime = '2026-02-30 15:51:13'; },
      (parcel: Parcel) => { parcel.trackinfoList[0]!.trackTime = '2026-03-02 24:00:00'; },
      (parcel: Parcel) => { parcel.trackinfoList[0]!.trackTime = null; },
      (parcel: Parcel) => { parcel.trackinfoList[0]!.info = { en: 'Outbound' }; },
      (parcel: Parcel) => { parcel.trackinfoList[0] = 'Outbound' as never; },
      (parcel: Parcel) => { parcel.trackinfoList = {} as never; },
      (parcel: Parcel) => { parcel.trackinfoList = Array.from({ length: 501 }, () => parcel.trackinfoList[0]!); },
      (parcel: Parcel) => { parcel.trackno = [WAREHOUSE]; },
      (_parcel: Parcel, envelope: Envelope) => { envelope.data.trackList.push(envelope.data.trackList[0]!); },
      (_parcel: Parcel, envelope: Envelope) => { envelope.data = null as never; },
      (_parcel: Parcel, envelope: Envelope) => { envelope.code = '200'; },
    ]) {
      expect(() => parseDhlink(changed('swiftx-at-warehouse', change), WAREHOUSE, LATER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps an unknown number, a refused lookup, a parcel without scans and a firewall block apart', async () => {
    const lookup = (body: unknown, number = UNKNOWN, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number });
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup({ ...fixture('not-found'), code: 500, msg: '系统繁忙' })).rejects.toMatchObject({ kind: 'indeterminate', reason: undefined });
    // DHLink lists a parcel it holds the order of, with its last leg, before a scan: the number is known.
    for (const rows of [null, []]) {
      await expect(lookup(changed('swiftx-at-warehouse', (parcel) => { parcel.trackinfoList = rows as never; }), WAREHOUSE))
        .rejects.toMatchObject({ kind: 'indeterminate', reason: 'listed', deliveryCarrier: 'swiftx', deliveryTrackingNumber: 'SWX990000000000000001' });
    }
    // So it answers such a parcel live: counted not found, under the number asked, with a last leg no table entry maps.
    const ordered = await lookup(changed('swiftx-at-warehouse', (parcel) => {
      Object.assign(parcel, { state: 1, logisticsNo: null, orderNo: null, lastTurnNo: 'ZZ9900000001', trackinfoList: null, templateNodeList: null });
    }), WAREHOUSE).catch((error: unknown) => error);
    expect(ordered).toMatchObject({ kind: 'indeterminate', reason: 'listed' });
    expect((ordered as { deliveryCarrier?: string }).deliveryCarrier).toBeUndefined();
    // A booked flight is no scan: the parcel is still only listed.
    await expect(lookup(changed('swiftx-at-warehouse', (parcel) => {
      parcel.trackinfoList = parcel.trackinfoList.slice(0, 1).map((row) => ({ ...row, info: '预计配载航班1月13日,Expected flight on January 13th' }));
    }), WAREHOUSE)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'listed' });
    // An unknown number's empty parcel is not found with an empty scan list too.
    await expect(lookup(changed('not-found', (parcel) => { parcel.trackinfoList = []; }))).rejects.toMatchObject({ kind: 'not_found' });
    // A reply without the parcel, or naming no number with another state, settles nothing: neither is DHLink's answer for an unknown number.
    await expect(lookup(changed('not-found', (parcel) => { parcel.state = 2; }))).rejects.toMatchObject({ kind: 'indeterminate', reason: undefined });
    await expect(lookup(changed('not-found', (_parcel, envelope) => { envelope.data.trackList = []; }))).rejects.toMatchObject({ kind: 'schema' });
    // The firewall refuses a headless browser's User-Agent with its page and HTTP 403.
    await expect(lookup(BLOCK_PAGE, UNKNOWN, { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(BLOCK_PAGE)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>DHLink</title></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', UNKNOWN, { status: 302, headers: { Location: 'https://www.dhlink.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    // The route answers every number: without it, the service moved.
    await expect(lookup('', UNKNOWN, { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('settles nothing on an empty answer for a DHLink number or a last leg’s number, in retrieval and recognition', async () => {
    // The search answers a parcel's DHLink number this way when the parcel has another
    // tracking number, and the last leg's number always.
    for (const number of ['FC9900000000009', 'SWX990000000000000009', 'GFUS99000000000009', 'QP990000006GB']) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('not-found')));
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
      await expect(carrier(fetcher).recognize!(number), number).rejects.toMatchObject({ kind: 'indeterminate' });
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
    // Other layouts are looked up by the tracking number they are: the empty answer is not found.
    for (const number of [UNKNOWN, 'LV990000010CN', 'FC99000000000099', 'SWX99000000000000009', 'GFUS9900000000009', 'YLUS0000000009']) {
      expect(() => parseDhlink(fixture('not-found'), number, LATER), number).toThrow(expect.objectContaining({ kind: 'not_found' }));
    }
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s during retrieval and recognition', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: WAREHOUSE })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(WAREHOUSE)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('recognizes a parcel DHLink lists under the number asked before a scan', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(changed('swiftx-at-warehouse', (parcel) => { parcel.trackinfoList = []; })));
    await expect(carrier(fetcher).recognize!(WAREHOUSE)).resolves.toEqual({ known: true, lastActivityAt: null });
  });

  it('recognizes a known parcel and the unknown-number answer, and asks nothing for a number it cannot take', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('usps-relayed'))).mockResolvedValueOnce(reply(fixture('not-found')));
    await expect(carrier(fetcher).recognize!(LINE)).resolves.toMatchObject({ known: true });
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).recognize!('NODIGITS')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('rejects numbers it cannot take and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['NODIGITS', 'FC99123', 'FC9912310000001/1', `FC${'9'.repeat(39)}`, 'FC'.repeat(40)]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: WAREHOUSE }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeDhlinkNumber('fc 9912.3100-00003')).toBe(LINE);
  });

  it('sends a read that failed to reach the site once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(fixture('usps-relayed')));
    await expect(carrier(fetcher).track({ number: LINE }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('ends a hanging read inside the caller’s budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(carrier(fetcher).track({ number: WAREHOUSE }, { budgetMs: 20.5 })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('routes a parcel filed under DHLink to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('usps-relayed')));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: LINE, carrier: 'dhlink' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'dhlink', source: 'dhlink', result: { current_stage: 'delivered', destination_country: 'US' } });
    expect(fetcher.mock.calls.some(([url]) => String(url) === DHLINK_API)).toBe(true);
  });
});

describe('DHLink status vocabulary', () => {
  it('records every node and wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      const code = entry.code ?? '';
      const wording = entry.wording ?? '';
      expect(statusMap.stage(code || null, normalizeStatusWording(wording)), `${code} ${wording}`).toBe(entry.stage ?? undefined);
      // The pending delivery's stage and the delivery's come from the scans around them, in transit and delivered on their own.
      expect(dhlinkStage(code, '', wording)?.stage, `${code} ${wording}`).toBe(({ DE001: 'delivered', DE002: 'in_transit' } as Record<string, string>)[code] ?? entry.stage);
    }
    expect(statusMapAnswer({ carrier: 'dhlink', providerCode: 'DE001', description: 'Shipment has delivered' }))
      .toMatchObject({ kind: 'intentional_gap', note: expect.stringContaining('unless the scans around it say otherwise') });
    expect(statusMapAnswer({ carrier: 'dhlink', providerCode: 'DE002', description: 'Out for delivery' }))
      .toMatchObject({ kind: 'intentional_gap', note: expect.stringContaining('last-mile partner') });
    // A line whose codes the map does not know is read by its node's name: the rail's pending delivery is DHLink's
    // step once the last-mile partner has the parcel, before that partner's own round.
    expect(dhlinkStage('ZZ001', 'Pending delivery', 'Synthetic note')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(dhlinkStage('DE002', 'Pending delivery', 'Out for delivery')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // PostNord's pre-advice before DHLink's warehouse scan, with or without its full stop.
    for (const description of ['We have received a notification from your shipper that they are preparing an item for you. The tracking information will be updated when the parcel is handed over to PostNord',
      'We have received a notification from your shipper that they are preparing an item for you. The tracking information will be updated when the parcel is handed over to PostNord.']) {
      expect(statusMapAnswer({ carrier: 'dhlink', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'registered' });
    }
    // The partners' relayed English goes through the shared rules.
    expect(dhlinkStage('', '', 'Out for Delivery SAMPLETOWN NY')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(dhlinkStage('', '', 'Synthetic note')).toBeNull();
    // The goods sent on to a place and their arrival there, whatever place they name.
    expect(dhlinkStage('', '', '货物到达示例城市')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // The hand-over to the US partner is no delivery.
    expect(statusMapAnswer({ carrier: 'dhlink', providerCode: null, description: '货物已交UPS/USPS/Fedex,The goods have been delivered to UPS/USPS/Fedex' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // Nor is the collection at the destination port.
    expect(dhlinkStage('', '', '目的港已提货 Delivery has been made at the destination port')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'dhlink', providerCode: 'SYNTHETIC', description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    for (const description of ['预计配载航班时间：10-23；Estimated loading flight time:10-23', '预计配载航班1月2日,Expected flight on January 2nd']) {
      expect(statusMapAnswer({ carrier: 'dhlink', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
    }
    expect(statusMapAnswer({ carrier: 'dhlink', providerCode: 'J014', description: 'Shipment has delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    // UniUni's scans keep their stage with the hub's place written first.
    expect(dhlinkStage('', '', 'Sampletown, Parcel received at UniUni sorting hub.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(dhlinkStage('', '', 'Sampletown, Parcel scanned and in transit')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // The last-mile carrier's facility on a US line, named by any code; another receiver is not read as one.
    expect(statusMapAnswer({ carrier: 'dhlink', providerCode: null, description: 'Parcel received by XYZ12.' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'dhlink', providerCode: null, description: 'Parcel received by the recipient.' })).toEqual({ kind: 'unknown' });
    // The destination customs' inspection and hold are customs; the warehouse's stocktaking moves nothing.
    expect(statusMapAnswer({ carrier: 'dhlink', providerCode: 'YC001', description: 'Package has been detained' })).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'dhlink', providerCode: null, description: 'Stocktaking delay' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
    // The day the flight is expected to leave, any day, is a forecast: the parcel keeps its stage.
    for (const description of ['Estimated flight departure: 11th.', 'Estimated flight departure: 2nd.', '航班延误，预计9号航班', '航班延误,预计12.19号航班']) {
      expect(statusMapAnswer({ carrier: 'dhlink', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
      expect(dhlinkStage('', '', description)).toBeNull();
    }
    // A clock alone names no step, nor does the empty label for a row's Chinese.
    for (const description of ['(13:05)', '( 9:40 )', '(中文:)']) {
      expect(statusMapAnswer({ carrier: 'dhlink', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/drops the row and the parcel keeps the stage it had/) });
    }
  });
});
