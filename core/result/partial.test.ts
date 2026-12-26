import { describe, expect, it } from 'vitest';
import type { CarrierEvent, CarrierResult } from './index.js';
import { fillPartialAnswer, isPartialAnswer, withoutWrittenAhead } from './partial.js';

// Synthetic numbers, clocks and wording.
const NUMBER = '1Z999AA10123456784';
const summary: CarrierResult = {
  status: 'in_transit', last_status_text: 'Synthetic status', last_update: '2026-01-03T09:00:00Z',
  expected_delivery: '2026-01-05', summary_only: true, events: [],
};
const history = {
  status: 'in_transit', last_status_text: 'Departed facility', last_update: '2026-01-03T09:00:00Z',
  events: [
    { time: '2026-01-03T09:00:00Z', description: 'Departed facility' },
    { time: '2026-01-02T18:00:00Z', description: 'Arrived at facility' },
    { time: '2026-01-01T12:00:00Z', description: 'Picked up' },
  ],
} satisfies CarrierResult;

describe('partial carrier answers', () => {
  it('are the ones marked status-only or truncated', () => {
    expect(isPartialAnswer(summary)).toBe(true);
    expect(isPartialAnswer({ ...history, history_truncated: true })).toBe(true);
    expect(isPartialAnswer(history)).toBe(false);
  });

  it('take a fuller history as it came, with the carrier facts it lacks', () => {
    const import_charges = { currency: 'EUR', customs: 12.34 };
    const filled = fillPartialAnswer('ups', NUMBER, { ...summary, import_charges }, { ...history, tracking_provider: 'Ship24' });
    expect(filled).toMatchObject({ tracking_provider: 'Ship24', expected_delivery: '2026-01-05', last_status_text: 'Departed facility',
      import_charges });
    // The provider's events are not resolved: hosts classify them as they persist them.
    expect(filled?.events).toEqual(history.events);
    // The last day to collect stands beside a history in which the parcel still waits.
    const waits = { ...summary, current_stage: 'ready_for_pickup', pickup_deadline: '2026-01-09' };
    const arrival = { time: '2026-01-04T09:00:00Z', description: 'Ready for collection', stage: 'ready_for_pickup' };
    const relayed = { ...history, last_status_text: 'Ready for collection', last_update: arrival.time, events: [arrival, ...history.events] };
    expect(fillPartialAnswer('ups', NUMBER, waits, { ...relayed, current_stage: 'ready_for_pickup' })).toHaveProperty('pickup_deadline', '2026-01-09');
    expect(fillPartialAnswer('ups', NUMBER, waits, { ...relayed, current_stage: 'delivered', status: 'delivered' })).not.toHaveProperty('pickup_deadline');
    // The point's hours come with the point, to an answer in which the parcel waits and no other point is named.
    const pickup_hours = { time_zone: 'Europe/Paris', read_at: '2026-01-04T10:00:00Z', days: { '2026-01-05': [['09:00', '12:00'] as [string, string]] } };
    const opens = { ...summary, current_stage: 'ready_for_pickup', pickup_point: 'Synthetic shop', pickup_hours };
    expect(fillPartialAnswer('ups', NUMBER, opens, { ...relayed, current_stage: 'ready_for_pickup' })).toMatchObject({ pickup_point: 'Synthetic shop', pickup_hours });
    expect(fillPartialAnswer('ups', NUMBER, opens, { ...relayed, current_stage: 'ready_for_pickup', pickup_point: 'Another shop' })).not.toHaveProperty('pickup_hours');
    expect(fillPartialAnswer('ups', NUMBER, opens, { ...relayed, current_stage: 'delivered', status: 'delivered' })).not.toHaveProperty('pickup_hours');
    const coded = { ...summary, pickup_code: 'EXAMPLE1' };
    expect(fillPartialAnswer('ups', NUMBER, coded, relayed)).toHaveProperty('pickup_code', 'EXAMPLE1');
    expect(fillPartialAnswer('ups', NUMBER, coded, { ...relayed, current_stage: 'delivered', status: 'delivered' })).not.toHaveProperty('pickup_code');
    // A carrier's withdrawn estimate is one of its facts too.
    const withdrawn = { ...summary, expected_delivery: null, expected_delivery_withdrawn: true as const };
    const stale = { ...history, expected_delivery: summary.expected_delivery, expected_delivery_from: '2026-01-04' };
    const merged = fillPartialAnswer('ups', NUMBER, withdrawn, stale);
    expect(merged).toMatchObject({ expected_delivery: null, expected_delivery_withdrawn: true });
    expect(merged).not.toHaveProperty('expected_delivery_from');
    expect(fillPartialAnswer('ups', NUMBER, withdrawn, history)).toMatchObject({ expected_delivery_withdrawn: true });
  });

  it('give a fuller history who took the parcel and where, beside the copies of their own scans', () => {
    const delivery = { time: '2026-01-04T12:00:00+01:00', description: 'Item delivered', stage: 'delivered', location: 'AB1 2CD, GB' };
    const direct = { status: 'delivered', current_stage: 'delivered', last_status_text: 'Item delivered', last_update: delivery.time,
      receiver_name: 'Example Recipient', receiver_address: 'Example Street 1, AB1 2CD', signed_by: 'EXAMPLE',
      history_truncated: true, events: [delivery] } satisfies CarrierResult;
    const copy = { time: '2026-01-04T11:00:00Z', description: 'Delivered', stage: 'delivered' };
    const relayed = (...events: CarrierEvent[]) => fillPartialAnswer<CarrierResult>('ups', NUMBER, direct, { ...history, status: 'delivered',
      current_stage: 'delivered', last_status_text: 'Delivered', last_update: copy.time, events: [...events, ...history.events] });
    expect(relayed(copy)).toMatchObject({ receiver_name: 'Example Recipient', receiver_address: 'Example Street 1, AB1 2CD', signed_by: 'EXAMPLE' });
    // Only the copy of the scan gains its place, and keeps its own words.
    expect(relayed(copy)?.events).toEqual([{ ...copy, location: 'AB1 2CD, GB' }, ...history.events]);
    expect(relayed({ ...copy, location: 'GB' })?.events?.[0]).toHaveProperty('location', 'AB1 2CD, GB');
    // A place of the provider's own stays, and a scan of another minute or stage is none of the carrier's.
    expect(relayed({ ...copy, location: 'Example Town' })?.events?.[0]).toHaveProperty('location', 'Example Town');
    expect(relayed({ ...copy, time: '2026-01-04T11:05:00Z' })?.events?.[0]).not.toHaveProperty('location');
    expect(relayed({ ...copy, description: 'Out for delivery', stage: 'out_for_delivery' }, copy)?.events?.[0]).not.toHaveProperty('location');
    // Two copies of one minute may be two scans.
    expect(relayed(copy, { ...copy, description: 'Delivered to the recipient' })?.events?.[0]).not.toHaveProperty('location');
  });

  it('stand against a history that is no fuller, names another carrier or is behind the carrier', () => {
    expect(fillPartialAnswer('ups', NUMBER, { ...history, history_truncated: true }, history)).toBeNull();
    expect(fillPartialAnswer('ups', NUMBER, summary, { ...history, discovered_carrier: 'fedex' })).toBeNull();
    expect(fillPartialAnswer('ups', NUMBER, { ...summary, last_update: '2026-01-04T09:00:00Z' }, history)).toBeNull();
  });

  it('set aside the rows a history says another carrier reported', () => {
    const label = { status: 'pending', last_status_text: 'Label created', last_update: '2026-01-01T00:00:00Z',
      events: [{ time: '2026-01-01T00:00:00Z', description: 'Label created', stage: 'registered' }] } satisfies CarrierResult;
    const by = (reporting_carrier: string, event: CarrierEvent): CarrierEvent => ({ ...event, reporting_carrier });
    const [departed, arrived, picked] = history.events as [CarrierEvent, CarrierEvent, CarrierEvent];
    // Another parcel's trip beside one row of the carrier's, as a provider files a YunExpress parcel's under a DHL Paket number.
    const mixed = { ...history, events: [by('Yun Express', departed), by('Yun Express', arrived), by('UPS', picked)] };
    expect(fillPartialAnswer('ups', NUMBER, label, { ...history, events: [departed, arrived, picked] })).not.toBeNull();
    expect(fillPartialAnswer('ups', NUMBER, label, mixed)).toBeNull();
    // The carrier's own rows, another network of its brand's and a carrier the catalog does not know stay.
    const own = { ...history, events: [by('UPS', departed), by('Example Freight Co', arrived), by('Yun Express', picked)] };
    expect(fillPartialAnswer('ups', NUMBER, label, own)?.events).toEqual([own.events[0], own.events[1]]);
    expect(fillPartialAnswer('dpd', NUMBER, label, { ...history, events: [by('DPD Germany', departed), by('DPD Germany', arrived)] }))
      .not.toBeNull();
  });

  it('take a history that names another network of the carrier\'s brand', () => {
    expect(fillPartialAnswer('gofo-fr', NUMBER, summary, { ...history, discovered_carrier: 'gofo' })).not.toBeNull();
    expect(fillPartialAnswer('dpd', NUMBER, summary, { ...history, discovered_carrier: 'dpd-de' })).not.toBeNull();
    expect(fillPartialAnswer('gofo-fr', NUMBER, summary, { ...history, discovered_carrier: 'gls-fr' })).toBeNull();
    // A carrier whose id merely starts like a brand is not one of its networks.
    expect(fillPartialAnswer('dhl', NUMBER, summary, { ...history, discovered_carrier: 'dhlink' })).toBeNull();
  });

  it('keep the carrier\'s delivery over a history that has not reached it', () => {
    const delivered = { ...summary, status: 'delivered', last_status_text: 'Delivered', last_update: '2026-01-02T08:00:00Z' } as const;
    expect(fillPartialAnswer('ups', NUMBER, delivered, history)).toBeNull();
    const after = { ...history, events: [{ time: '2026-01-03T09:00:00Z', description: 'Processing' },
      { time: '2026-01-02T08:00:00Z', description: 'Delivered' }, ...history.events.slice(2)] };
    expect(fillPartialAnswer('ups', NUMBER, delivered, after)).toMatchObject({ status: 'delivered', current_stage: 'delivered',
      last_status_text: 'Delivered' });
    expect(fillPartialAnswer('ups', NUMBER, delivered, after)).not.toHaveProperty('expected_delivery');
    // The provider's own estimate does not outlive the delivery either.
    const estimated = { ...after, expected_delivery: '2026-01-06', expected_delivery_from: '2026-01-05' };
    const filled = fillPartialAnswer('ups', NUMBER, delivered, estimated);
    expect(filled).toMatchObject({ current_stage: 'delivered', expected_delivery: null });
    expect(filled).not.toHaveProperty('expected_delivery_from');
  });
});

describe('rows a carrier wrote ahead', () => {
  // A timeline on a Beijing clock: the provider relays two rows the carrier holds back, and one scan of its own.
  const customs = { time: '2026-01-03T01:00:17Z', description: 'Customs clearance', stage: 'customs' };
  const arrived = { time: '2026-01-02T18:00:00Z', description: 'Arrived at facility', stage: 'in_transit' };
  const departed = { time: '2026-01-01T02:06:28Z', description: 'Departed facility', stage: 'in_transit' };
  const relayed = {
    status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map', last_status_text: 'Customs clearance',
    last_update: customs.time, events: [customs, arrived, departed],
  } satisfies CarrierResult;
  const ahead = ['2026-01-03T09:00:17+08:00', '2026-01-01T10:06:28+08:00'];

  it('are set aside from a provider\'s answer, at the same instant within a minute or the same wall time', () => {
    expect(withoutWrittenAhead(relayed, ahead)).toMatchObject({ status: 'unknown', last_status_text: 'Arrived at facility',
      last_update: arrived.time, events: [arrived] });
    expect(withoutWrittenAhead(relayed, ahead)).not.toHaveProperty('current_stage');
    // A provider that drops the seconds, or labels the carrier's wall clock as UTC.
    expect(withoutWrittenAhead({ ...relayed, events: [arrived, { ...departed, time: '2026-01-01T02:06:00Z' }] }, ahead)?.events).toEqual([arrived]);
    expect(withoutWrittenAhead({ ...relayed, events: [arrived, { ...departed, time: '2026-01-01T10:06:28Z' }] }, ahead)?.events).toEqual([arrived]);
    // The newest row stays, and with it the provider's status.
    expect(withoutWrittenAhead(relayed, ahead.slice(1))).toMatchObject({ current_stage: 'customs', events: [customs, arrived] });
  });

  it('are set aside from a fallback that fills a carrier\'s partial answer that names them', () => {
    const direct = { ...summary, last_update: '2026-01-01T00:00:00Z', written_ahead: ahead };
    expect(fillPartialAnswer('ups', NUMBER, direct, relayed)?.events).toEqual([arrived]);
    // The steps the carrier wrote stay beside the fallback's scans.
    const planned_events = [{ time: ahead[0]!, description: 'Departed from facility' }];
    expect(fillPartialAnswer<CarrierResult>('ups', NUMBER, { ...direct, planned_events }, relayed)?.planned_events).toEqual(planned_events);
    // A fallback left with nothing, or no fuller than the carrier, leaves the carrier's answer.
    expect(fillPartialAnswer('ups', NUMBER, direct, { ...relayed, events: [customs, departed] })).toBeNull();
    expect(fillPartialAnswer('ups', NUMBER, { ...direct, events: [{ ...arrived, time: '2026-01-02T18:30:00Z' }], summary_only: false,
      history_truncated: true }, { ...relayed, events: [customs, { ...arrived, time: '2026-01-02T18:31:00Z' }, departed] })).toBeNull();
  });

  it('are set aside from 17TRACK\'s copies by the clock it showed, when the carrier names them by their wall clocks', () => {
    // HUA Express keeps wall clocks: it names the rows it holds back without an offset, and 17TRACK gives their instant
    // in UTC with the Beijing clock it showed beside it.
    const scan = { time: '2026-11-26T04:04:23Z', description: 'Parcel Data Received', stage: 'registered', provider_time_iso: '2026-11-26T12:04:23+08:00' };
    const copy = { time: '2026-12-01T04:04:34Z', description: 'YOUR PACKAGE IS MOVING WITHIN THE NETWORK', stage: 'in_transit',
      provider_time_iso: '2026-12-01T12:04:34+08:00' };
    const provider = { status: 'in_transit', current_stage: 'in_transit', last_status_text: copy.description, last_update: copy.time,
      events: [copy, scan] } satisfies CarrierResult;
    expect(withoutWrittenAhead(provider, ['2026-12-01T12:04:34'])?.events).toEqual([scan]);
    // Another second on that minute is another row.
    expect(withoutWrittenAhead(provider, ['2026-12-01T12:04:35'])).toBe(provider);
  });

  it('leave nothing of an answer made only of them, and an answer without them as it came', () => {
    expect(withoutWrittenAhead({ ...relayed, events: [departed], last_update: departed.time }, ahead)).toBeNull();
    expect(withoutWrittenAhead({ ...summary, last_update: '2026-01-03T01:00:40Z' }, ahead)).toBeNull();
    // A scan on the same wall minute with other seconds is another scan.
    expect(withoutWrittenAhead(history, ahead)).toBe(history);
    expect(withoutWrittenAhead(relayed, [])).toBe(relayed);
  });
});
