// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { returnTripOf } from '../../core/catalog/statusMaps.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { withReturnTrip, withStoppedParcel } from './returnTrip.js';

// Synthetic USPS wordings, newest first, as a provider relays them.
const scan = (time: string, description: string, stage: string, extra: Partial<CarrierEvent> = {}): CarrierEvent =>
  ({ time, description, stage, stage_source: 'wording:shared', ...extra });
const history = (): CarrierEvent[] => [
  scan('2026-11-01T18:54:00Z', 'Arrived at USPS Facility', 'in_transit'),
  scan('2026-11-01T18:25:00Z', 'Departed USPS Facility', 'in_transit'),
  scan('2026-10-30T19:40:00Z', 'Refused', 'returned'),
  scan('2026-10-30T19:13:00Z', 'Return to Sender Processed', 'returned'),
  scan('2026-10-30T15:02:00Z', 'Out for Delivery', 'out_for_delivery'),
  scan('2026-10-30T12:01:00Z', 'Arrived at USPS Facility', 'in_transit'),
];
const answer = (events: CarrierEvent[], extra: Partial<CarrierResult> = {}): CarrierResult =>
  ({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:shared', events, ...extra });

describe('a provider copy of a USPS return', () => {
  it('reads the scans after the return began as the trip back, as USPS does', () => {
    const read = withReturnTrip(answer(history()), 'usps');
    expect(read).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    expect(read.events!.map((event) => [event.description, event.stage, event.provider_leg ?? null])).toEqual([
      ['Arrived at USPS Facility', 'exception', 'return'],
      ['Departed USPS Facility', 'exception', 'return'],
      ['Refused', 'exception', 'return'],
      ['Return to Sender Processed', 'exception', 'return'],
      ['Out for Delivery', 'out_for_delivery', null],
      ['Arrived at USPS Facility', 'in_transit', null],
    ]);
    expect(read.events![0]).toMatchObject({ stage_source: 'carrier_map' });
  });

  it("reads the sender's delivery as the return's end", () => {
    const events = [scan('2026-11-04T16:00:00Z', 'Delivered, To Original Sender', 'delivered'), ...history()];
    const read = withReturnTrip(answer(events, { status: 'delivered', current_stage: 'delivered' }), 'usps');
    expect(read).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(read.events![0]).toMatchObject({ description: 'Returned to the sender', stage: 'returned', provider_leg: 'return' });
  });

  it("reads a missed delivery to the sender as the return under way", () => {
    const events = [scan('2026-11-03T18:31:00Z', 'Redelivery Scheduled for Next Business Day', 'failed_attempt'),
      scan('2026-11-03T18:02:00Z', 'Out for Delivery', 'out_for_delivery'), ...history()];
    const read = withReturnTrip(answer(events, { status: 'exception', current_stage: 'failed_attempt' }), 'usps');
    expect(read).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    expect(read.events!.slice(0, 2).map((event) => [event.stage, event.provider_leg])).toEqual([['exception', 'return'], ['exception', 'return']]);
  });

  it("reads the return's start as under way whatever the provider's rules read it as", () => {
    const events = history().map((event) => event.description === 'Return to Sender Processed' ? { ...event, stage: 'exception' } : event);
    const read = withReturnTrip(answer(events), 'usps');
    expect(read.events![3]).toMatchObject({ stage: 'exception', stage_source: 'wording:shared', provider_leg: 'return' });
    expect(read.events![2]).toMatchObject({ stage: 'exception', stage_source: 'carrier_map', provider_leg: 'return' });
  });

  it('keeps the whole trip returned for a carrier that never says when the sender has the parcel', () => {
    const events = [scan('2026-11-02T14:41:00Z', 'Received at SAMPLE HUB.', 'in_transit'),
      scan('2026-11-01T18:05:00Z', 'Consignment has been listed for reversed back.', 'exception'), scan('2026-11-01T10:05:00Z', 'Assigned to rider.', 'out_for_delivery')];
    const read = withReturnTrip(answer(events), 'steadfast');
    expect(read).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(read.events!.map((event) => [event.stage, event.provider_leg ?? null])).toEqual([['returned', 'return'], ['returned', 'return'], ['out_for_delivery', null]]);
  });

  it("starts the return at an expired forwarding order the provider's rules leave unread", () => {
    const events = [scan('2026-11-02T14:41:00Z', 'Forward Expired', 'pending', { stage_source: 'none' }),
      scan('2026-11-01T18:05:00Z', 'Delivered, In/At Mailbox', 'delivered'), ...history().slice(4)];
    const read = withReturnTrip(answer(events, { status: 'delivered', current_stage: 'delivered' }), 'usps');
    expect(read).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    expect(read.events!.slice(0, 2).map((event) => [event.description, event.stage, event.provider_leg ?? null])).toEqual([
      ['Forward Expired', 'exception', 'return'],
      ['Delivered, In/At Mailbox', 'delivered', null],
    ]);
  });

  it('takes the carrier the provider names when it was asked about none', () => {
    expect(withReturnTrip(answer(history(), { discovered_carrier: 'usps' }), null)).toMatchObject({ current_stage: 'exception' });
    expect(withReturnTrip(answer(history(), { discovered_carrier: 'usps' }), 'unknown')).toMatchObject({ current_stage: 'exception' });
  });

  it("leaves other carriers' histories, and a return another carrier's scan tells, as they are", () => {
    const other = answer(history());
    expect(withReturnTrip(other, 'la-poste')).toBe(other);
    expect(withReturnTrip(other, null)).toBe(other);
    const relayed = answer(history().map((event) => ({ ...event, reporting_carrier: 'Canada Post' })));
    expect(withReturnTrip(relayed, 'usps')).toBe(relayed);
    const unreturned = answer(history().slice(4));
    expect(withReturnTrip(unreturned, 'usps')).toBe(unreturned);
  });

  it("starts the trip on USPS's own reading of the wording", () => {
    const { starts, stage } = returnTripOf('usps')!;
    expect(stage).toBe('exception');
    expect(starts('Return to Sender Processed')).toBe(true);
    expect(starts('REFUSED')).toBe(true);
    expect(starts('Forward Expired')).toBe(true);
    expect(starts('Moved, Left no Address')).toBe(true);
    expect(starts('Forwarded')).toBe(false);
    expect(starts('Arrived at USPS Facility')).toBe(false);
    expect(returnTripOf('la-poste')).toBeUndefined();
    expect(returnTripOf('unknown')).toBeUndefined();
  });
});

describe('a provider copy of a return its carrier can give up', () => {
  // Newest first, each scan with the stage the shared rules give its words.
  const read = (carrier: string, ...scans: (readonly [string, string])[]) => withReturnTrip(answer(
    scans.map(([words, stage], index) => scan(`2026-10-${20 - index}T10:00:00Z`, words, stage)), { status: 'delivered', current_stage: scans[0]![1] }), carrier);

  it("reads GOFO's round or corrected address as the recipient's until the return is booked or under way", () => {
    const [taken, round, corrected, hub] = [['Delivered, Door/Yard', 'delivered'], ['Out for Delivery', 'out_for_delivery'], ['Address Corrected.', 'in_transit'],
      ['Arrived at GOFO Regional Hub', 'in_transit']] as const;
    const [initiated, booked, underWay] = [['Return Initiated', 'exception'], ['Return to Sender Processed', 'exception'], ['In Transit, Return in Progress', 'exception']] as const;
    for (const scans of [[round], [round, corrected], [round, hub], [round, corrected, booked]]) {
      expect(read('gofo', taken, ...scans, initiated)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    }
    for (const scans of [[round, booked], [round, hub, underWay, booked], [hub]]) {
      expect(read('gofo', taken, ...scans, initiated)).toMatchObject({ status: 'exception', current_stage: 'returned' });
    }
    // Another carrier's round gives nothing up.
    const other = [scan('2026-10-19T10:00:00Z', 'Out for Delivery', 'out_for_delivery', { reporting_carrier: 'USPS' }), scan('2026-10-18T10:00:00Z', ...initiated)];
    expect(withReturnTrip(answer(other), 'gofo')).toMatchObject({ current_stage: 'exception' });
  });

  it("reads a signature after Deppon's refusal as the recipient's, unless the parcel has left for its sender", () => {
    const [signed, refused, arrived] = [['正常签收，此件已由本人签收', 'delivered'], ['客户拒签，货物退回中', 'exception'], ['到达示例转运场', 'in_transit']] as const;
    expect(read('deppon', signed, refused, arrived)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    const left = ['离开示例经营分部，下一部门示例转运场，预计到达下一部门时间2026-10-18 20:00', 'in_transit'] as const;
    expect(read('deppon', signed, arrived, left, refused, arrived)).toMatchObject({ status: 'exception', current_stage: 'returned' });
  });
});

describe('a provider copy of a parcel JD or YTO stopped', () => {
  const stopped = [
    scan('2026-10-05T01:30:00Z', '您的快件已离开的路上', 'in_transit'), scan('2026-10-05T01:00:00Z', '您的快件已到达', 'in_transit'),
    scan('2026-10-04T10:00:00Z', '您的快件已拦截成功，正在退回寄件人', 'exception'), scan('2026-10-04T05:00:00Z', '您的快件已到达', 'in_transit'),
  ];

  it('reads the scans after the stop as the way back', () => {
    const read = withStoppedParcel(answer(stopped));
    expect(read).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    expect(read.events!.map((event) => [event.stage, event.provider_leg ?? null])).toEqual([
      ['exception', 'return'], ['exception', 'return'], ['exception', null], ['in_transit', null]]);
    const back = withStoppedParcel(answer([scan('2026-10-06T02:00:00Z', '您的快件已签收', 'delivered'), ...stopped], { status: 'delivered', current_stage: 'delivered' }));
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned' });
  });

  it('reads a parcel a YTO branch sends back the same way, up to its wait at the sender\'s station', () => {
    const read = withStoppedParcel(answer([scan('2026-10-06T05:00:00Z', '您的快件已到达[示例驿站]，请您及时取件', 'ready_for_pickup'),
      scan('2026-10-06T01:00:00Z', '【示例市】的示例正在为您派件', 'out_for_delivery'),
      scan('2026-10-04T10:00:00Z', '您的快件已被【示例市】安排退回，退回原因：发件人要求退回', 'exception'),
      scan('2026-10-04T05:00:00Z', '您的快件已经到达【示例市】', 'in_transit')], { status: 'in_transit', current_stage: 'ready_for_pickup' }));
    expect(read).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(read.events!.map((event) => [event.stage, event.provider_leg ?? null])).toEqual([
      ['exception', 'return'], ['exception', 'return'], ['exception', null], ['in_transit', null]]);
  });

  it('reads a parcel its sender calls back the same way, its refusal and its new label after that among the scans', () => {
    const read = withReturnStates(withStoppedParcel(answer([scan('2026-10-04T12:00:00Z', '换单打印，新运单号JDEXAMPLE', 'in_transit'),
      scan('2026-10-04T10:01:00Z', '您的快件派送不成功【原因：客户无理由拒收】', 'failed_attempt'),
      scan('2026-10-04T10:00:00Z', '应寄件人的要求，快件将退回', 'failed_attempt'),
      scan('2026-10-04T05:00:00Z', '您的快件正在派送中', 'out_for_delivery')])));
    expect(read).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(read.events!.map((event) => [event.stage, event.return_state ?? null])).toEqual([
      ['exception', 'under_way'], ['failed_attempt', 'under_way'], ['failed_attempt', 'under_way'], ['out_for_delivery', null]]);
  });

  it('leaves a history the stop ends, or without one, as it is', () => {
    for (const events of [stopped.slice(2), stopped.slice(3), []]) {
      const other = answer(events);
      expect(withStoppedParcel(other)).toBe(other);
    }
  });
});
