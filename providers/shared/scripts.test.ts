// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { GZYL } from '../../carriers/gzyl/parser.js';
import { ONE_BATCH_SCRIPTS } from '../../carriers/gzyl/script.js';
import { MTSCN } from '../../carriers/mtscn/parser.js';
import { PENGYOU } from '../../carriers/pengyou/parser.js';
import { XINGHE_FREIGHT } from '../../carriers/xinghe-freight/parser.js';
import { YUSUDA } from '../../carriers/yusuda/parser.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import type { CarrierResult } from '../../core/result/index.js';
import { UniversalTracker } from '../universal.js';
import { PLANNED_DELIVERIES, withoutScriptCopies } from './scripts.js';

// A synthetic copy of GZYL's script, as a provider relays it under GZYL's name.
const relayed = (overrides: Partial<CarrierResult> = {}): CarrierResult => ({
  tracking_provider: '17TRACK', status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
  last_status_text: 'Delivered Sampletown', last_update: '2026-03-14T10:00:00+08:00', reported_carriers: ['GZYL'],
  events: [
    { time: '2026-03-14T10:00:00+08:00', description: 'Delivered Sampletown', stage: 'delivered', stage_source: 'carrier_map', reporting_carrier: 'GZYL' },
    { time: '2026-03-02T15:07:14+08:00', description: 'Arrive at the cross border receiving point', stage: 'accepted', stage_source: 'carrier_map', reporting_carrier: 'GZYL' },
    { time: '2026-03-01T22:36:51+08:00', description: 'Order information received', stage: 'registered', stage_source: 'carrier_map', reporting_carrier: 'GZYL' },
  ],
  ...overrides,
});

describe('provider copies of a one-batch script', () => {
  it('names the tenants that keep only the order’s registration from their script', () => {
    for (const tenant of [GZYL, XINGHE_FREIGHT, YUSUDA, MTSCN, PENGYOU]) expect(ONE_BATCH_SCRIPTS.has(tenant.carrier), tenant.carrier).toBe(tenant.oneBatch === true);
  });

  it('keeps only the order’s registration, and reads the status from it', () => {
    const kept = withoutScriptCopies(relayed(), '17TRACK');
    expect(kept.events!.map((event) => event.description)).toEqual(['Order information received']);
    expect(kept).toMatchObject({ last_update: '2026-03-01T22:36:51+08:00', last_status_text: 'Order information received' });
    expect(kept).not.toHaveProperty('current_stage');
    // Xinghe Freight's rows, under the name 17TRACK gives them.
    const xinghe = relayed({ events: relayed().events!.map((event) => ({ ...event, reporting_carrier: 'GZXH' })) });
    expect(withoutScriptCopies(xinghe, '17TRACK').events).toHaveLength(1);
  });

  it('keeps another carrier’s rows, and a parcel’s when the provider names another carrier', () => {
    const post = { time: '2026-03-15T09:00:00+01:00', description: 'Delivered', stage: 'delivered', stage_source: 'carrier_map', reporting_carrier: 'Swiss Post' };
    const handed = relayed({ reported_carriers: ['GZYL', 'Swiss Post'], events: [post, ...relayed().events!] });
    expect(withoutScriptCopies(handed, '17TRACK').events!.map((event) => event.description)).toEqual(['Delivered', 'Order information received']);
    // Rows without a carrier's name are the parcel's carrier's, unless the provider names several.
    const unnamed = relayed({ discovered_carrier: 'gzyl', events: relayed().events!.map((event) => ({ ...event, reporting_carrier: undefined })) });
    expect(withoutScriptCopies(unnamed, 'Ship24').events).toHaveLength(1);
    expect(withoutScriptCopies({ ...unnamed, reported_carriers: ['GZYL', 'Swiss Post'] }, 'Ship24').events).toHaveLength(3);
    // Another carrier's answer is untouched.
    const other = relayed({ events: relayed().events!.map((event) => ({ ...event, reporting_carrier: 'Swiss Post' })) });
    expect(withoutScriptCopies(other, '17TRACK')).toBe(other);
  });

  it('sets aside the round and the delivery of a carrier that writes them from its plan, and keeps its other rows', () => {
    for (const name of ['JETSPEED', 'Quick Fort', 'Horche Global', 'XYL-Ships']) {
      expect(PLANNED_DELIVERIES.has(carrierIdFromName(name) ?? ''), name).toBe(true);
      const plan = relayed({ reported_carriers: [name], events: [
        { time: '2026-03-14T10:00:00+08:00', description: 'Delivered', stage: 'delivered', stage_source: 'carrier_map', reporting_carrier: name },
        { time: '2026-03-14T02:00:00+08:00', description: 'Out for delivery', stage: 'out_for_delivery', stage_source: 'carrier_map', reporting_carrier: name },
        { time: '2026-03-12T15:07:14+08:00', description: 'Arrived at the delivery station', stage: 'in_transit', stage_source: 'carrier_map', reporting_carrier: name },
      ] });
      const kept = withoutScriptCopies(plan, '17TRACK');
      expect(kept.events!.map((event) => event.description), name).toEqual(['Arrived at the delivery station']);
      expect(kept).not.toHaveProperty('current_stage');
    }
  });

  it('sets aside every row of XYL-Ships\'s route template, and keeps the rows entered for the parcel alone', () => {
    const name = 'XYL-Ships';
    const plan = relayed({ reported_carriers: [name], events: [
      { time: '2026-03-12T15:07:14+08:00', description: 'Arriving at the transit hub, waiting for distribution', stage: 'in_transit', stage_source: 'carrier_map', reporting_carrier: name },
      { time: '2026-03-08T18:40:00+08:00', description: 'Initiated customs clearance at destination country.', stage: 'customs', stage_source: 'carrier_map', reporting_carrier: name },
      { time: '2026-03-06T22:10:00+08:00', description: 'Package in transit. Flight containing package has departed.', stage: 'in_transit', stage_source: 'carrier_map', reporting_carrier: name },
      { time: '2026-03-02T10:11:00+08:00', description: 'Shipment inbound in sorting center', stage: 'accepted', stage_source: 'carrier_map', reporting_carrier: name },
    ] });
    expect(withoutScriptCopies(plan, '17TRACK').events!.map((event) => event.description))
      .toEqual(['Initiated customs clearance at destination country.', 'Package in transit. Flight containing package has departed.']);
    expect(() => withoutScriptCopies(relayed({ reported_carriers: [name], events: [plan.events![0]!, plan.events![3]!] }), '17TRACK'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'written_ahead' }));
  });

  it('sets aside the rows an agent’s timer writes on Shouwu’s tracker, by the words no other line uses', () => {
    const row = (day: number, description: string, stage: string) => ({ time: `2026-03-${day}T10:00:00+08:00`, description, stage, stage_source: 'carrier_map' });
    const copy = relayed({ reported_carriers: ['SWE'], discovered_carrier: 'shouwu', events: [row(14, 'Shipment delivered to customer', 'delivered'),
      row(13, 'During delivery', 'in_transit'), row(12, 'Shipment delivered to customer | The shipment has been successfully delivered', 'delivered'), row(11, '到达收货点', 'accepted')] as CarrierResult['events'] });
    expect(withoutScriptCopies(copy, '17TRACK').events!.map((event) => event.time!.slice(8, 10))).toEqual(['12', '11']);
  });

  it('sets aside the plan TipTop’s tracker writes for a parcel to Europe, and keeps its scans', () => {
    const row = (day: string, description: string, stage: string) => ({ time: `2026-03-${day}T10:00:00+08:00`, description, stage, stage_source: 'carrier_map' });
    const copy = relayed({ reported_carriers: ['TipTop'], discovered_carrier: 'tiptop', events: [row('29', 'Delivery', 'delivered'), row('27', 'Item out for delivery', 'out_for_delivery'),
      row('14', 'Arrive at the destination country', 'in_transit'), { ...row('04', 'Shipment departed from facility', 'in_transit'), time: '2026-03-04T14:27:50+08:00' },
      row('03', 'The package has arrived at the warehouse and scanning is complete', 'accepted'), row('02', 'Shipment information received', 'registered')] as CarrierResult['events'] });
    expect(withoutScriptCopies(copy, '17TRACK')).toMatchObject({ last_status_text: 'The package has arrived at the warehouse and scanning is complete',
      events: [{ stage: 'accepted' }, { stage: 'registered' }] });
    // The carrier of a parcel to the United States words its steps otherwise, and the parcel leaves the warehouse as it arrives.
    const line = relayed({ reported_carriers: ['TipTop'], discovered_carrier: 'tiptop', events: [row('29', 'Delivered, In/At Mailbox', 'delivered'),
      row('24', 'Custom clearance completed', 'in_transit'), row('03', 'Shipment departed from facility', 'in_transit'),
      row('03', 'The package has arrived at the warehouse and scanning is complete', 'accepted')] as CarrierResult['events'] });
    expect(withoutScriptCopies(line, '17TRACK').events).toHaveLength(4);
  });

  it('keeps only the order’s registration of the carriers on CTTYEX’s system and of StarinTlship', () => {
    for (const name of ['CTTYEX', 'LinHan', 'ZHECHENG', 'DDGYL', 'Jifan', 'JIAYANG', 'CSJWL', 'StarinTlship']) {
      expect(carrierIdFromName(name), name).toBeTruthy();
      const copy = relayed({ reported_carriers: [name], events: relayed().events!.map((event) => ({ ...event, reporting_carrier: name })) });
      expect(withoutScriptCopies(copy, '17TRACK').events!.map((event) => event.stage), name).toEqual(['registered']);
    }
  });

  it('keeps StarinTlship’s other feed, which opens with the acceptance and no registration', () => {
    const row = (time: string, description: string, stage: string) => ({ time, description, stage, stage_source: 'carrier_map', reporting_carrier: 'StarinTiship' });
    const accepted = row('2026-03-02T21:40:00+08:00', 'Shipment accepted', 'accepted');
    const feed = [row('2026-03-05T04:12:00+08:00', 'Customs clearance in destination country completed', 'in_transit'),
      row('2026-03-04T23:31:00+08:00', 'Arrive at your destination airport', 'in_transit'), accepted];
    const copy = (events: CarrierResult['events']) => relayed({ reported_carriers: ['StarinTiship'], events });
    expect(withoutScriptCopies(copy(feed), '17TRACK').events).toHaveLength(3);
    // The script opens with the order's registration, and words its acceptance otherwise.
    const registered = row('2026-03-01T10:00:00+08:00', 'Order information received', 'registered');
    expect(withoutScriptCopies(copy([...feed, registered]), '17TRACK').events).toEqual([registered]);
    expect(() => withoutScriptCopies(copy([feed[0]!, { ...accepted, description: 'Shipment accepted by carrier' }]), '17TRACK'))
      .toThrow(expect.objectContaining({ reason: 'written_ahead' }));
    // The same opening at another carrier on a script stays the script's.
    expect(() => withoutScriptCopies(relayed({ events: [{ ...accepted, reporting_carrier: 'GZYL' }] }), '17TRACK')).toThrow(expect.objectContaining({ reason: 'written_ahead' }));
  });

  it('sets aside the steps AnserX’s tracker computed, by their clocks, and keeps its other rows', () => {
    const row = (time: string, stage: string) => ({ time: `${time}+08:00`, description: `Synthetic ${stage}`, stage, stage_source: 'carrier_map' });
    // 119, then 248 hundredths of a day after the row before; the delivery carrier's scan between them stands at a time of its own.
    const copy = relayed({ reported_carriers: ['AnserX'], discovered_carrier: 'anserx', events: [row('2026-06-20T13:29:20', 'delivered'), row('2026-06-19T08:55:44', 'out_for_delivery'),
      row('2026-06-16T21:24:32', 'in_transit'), row('2026-06-08T10:41:29', 'accepted'), row('2026-06-05T18:26:13', 'registered')] as CarrierResult['events'] });
    expect(withoutScriptCopies(copy, '17TRACK').events!.map((event) => event.stage)).toEqual(['in_transit', 'accepted', 'registered']);
    const post = { ...row('2026-06-19T19:02:51', 'in_transit'), reporting_carrier: 'USPS' };
    const named = { ...copy, reported_carriers: ['AnserX', 'USPS'], events: [post, ...copy.events!.map((event) => ({ ...event, reporting_carrier: 'AnserX' }))] };
    expect(withoutScriptCopies(named, '17TRACK').events!.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'accepted', 'registered']);
  });

  it('sets aside the hand-over and the delivery TopYou’s timer wrote an hour apart', () => {
    const row = (time: string, description: string, stage: string) => ({ time: `2026-04-20T${time}Z`, description, stage, stage_source: 'carrier_map' });
    const copy = (delivered: string) => relayed({ reported_carriers: ['TopYou'], discovered_carrier: 'topyou', events: [row(delivered, 'Shipment delivered to customer', 'delivered'),
      row('13:27:41', 'Shipment is out for delivery', 'in_transit'), row('02:16:29', 'Shipment completed the customs clearance process at destination', 'in_transit')] as CarrierResult['events'] });
    expect(withoutScriptCopies(copy('14:27:41'), '17TRACK').events).toHaveLength(1);
    expect(withoutScriptCopies(copy('14:31:08'), '17TRACK').events).toHaveLength(3);
  });

  it('reads a copy of the script alone as no history', async () => {
    const script = relayed({ events: relayed().events!.slice(0, 2) });
    expect(() => withoutScriptCopies(script, '17TRACK')).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'written_ahead' }));
    // As every provider's answer is read.
    const browserLookup = vi.fn().mockResolvedValue({ ...script, tracking_provider: 'Ship24' });
    const tracker = new UniversalTracker({ providers: ['Ship24'], trawlUrl: '', fetcher: vi.fn<typeof fetch>(), browserLookup });
    await expect(tracker.fetchSource('Ship24', 'YL738TEST0001YQ', 20_000)).rejects.toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'written_ahead' }));
    browserLookup.mockResolvedValue({ ...relayed(), tracking_provider: 'Ship24' });
    await expect(tracker.fetchSource('Ship24', 'YL738TEST0001YQ', 20_000)).resolves.toMatchObject({ events: [expect.objectContaining({ stage: 'registered' })] });
  });
});
