import { describe, expect, it } from 'vitest';
import type { CarrierEvent, CarrierResult } from './index.js';
import { fillPartialAnswer, isPartialAnswer, joinPostalRegister, withoutWrittenAhead } from './partial.js';
import { resolveResult } from './resolve.js';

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

  describe('beside UPU\'s register', () => {
    // The two newest scans and the acceptance China Post gives a guest, in its words.
    const scan = (time: string, stage: string, description = 'Synthetic scan'): CarrierEvent => ({ time, stage, description });
    const own: CarrierResult = { status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Left the sorting centre',
      last_update: '2026-01-05T09:30:20+08:00', history_truncated: true, destination_country: 'JP', expected_delivery: '2026-01-20', events: [
        scan('2026-01-05T09:30:20+08:00', 'in_transit', 'Left the sorting centre'), scan('2026-01-04T20:00:00+08:00', 'in_transit'),
        scan('2026-01-01T10:00:00+08:00', 'accepted', 'Accepted')] };
    const register = (...events: CarrierEvent[]): CarrierResult => ({ status: 'in_transit', current_stage: events[0]!.stage, last_status_text: events[0]!.description,
      last_update: events[0]!.time ?? null, last_update_local: events[0]!.local_time ?? events[0]!.time!.slice(0, 19), expected_delivery: null,
      tracking_provider: 'UPU', tracking_source: 'structured-web-response', events });
    const fill = (direct: CarrierResult, ...events: CarrierEvent[]) => joinPostalRegister('china-post', 'EB123456785CN', direct, register(...events));
    const listed = (result: CarrierResult | null) => result?.events?.map(({ time, local_time, relayed_by }) => [time ?? local_time, relayed_by]);

    it('gain the rows they lack, marked, and stay the carrier\'s', () => {
      const filled = fill(own, scan('2026-01-04T08:00:00+08:00', 'in_transit', 'Departure'), scan('2026-01-03T21:00:00+08:00', 'customs'),
        scan('2026-01-01T10:00:00+08:00', 'accepted', 'Posting'));
      expect(listed(filled)).toEqual([['2026-01-05T09:30:20+08:00', undefined], ['2026-01-04T20:00:00+08:00', undefined],
        ['2026-01-04T08:00:00+08:00', 'UPU'], ['2026-01-03T21:00:00+08:00', 'UPU'], ['2026-01-01T10:00:00+08:00', undefined]]);
      expect(filled).toMatchObject({ last_status_text: 'Left the sorting centre', last_update: own.last_update, history_truncated: true, expected_delivery: '2026-01-20' });
      expect(filled).not.toHaveProperty('tracking_provider');
      expect(filled!.events!.at(-1)!.description).toBe('Accepted');
      // Fewer rows than the carrier's count too: they need not replace its history.
      expect(listed(fill(own, scan('2026-01-03T21:00:00+08:00', 'customs')))).toHaveLength(4);
      expect(fill(own, scan('2026-01-05T09:30:00+08:00', 'customs'), scan('2026-01-01T10:00:00+08:00', 'accepted'))).toBeNull();
    });

    it('take the state of a newer row, with the facts that still hold', () => {
      const arrived = fill(own, scan('2026-01-07T09:00:00+09:00', 'customs', 'Held by customs'), scan('2026-01-01T10:00:00+08:00', 'accepted'));
      expect(arrived).toMatchObject({ current_stage: 'customs', last_status_text: 'Held by customs', last_update: '2026-01-07T09:00:00+09:00',
        history_truncated: true, destination_country: 'JP', expected_delivery: '2026-01-20' });
      const delivered = fill(own, scan('2026-01-09T09:00:00+09:00', 'delivered', 'Final delivery'));
      expect(delivered).toMatchObject({ current_stage: 'delivered', last_status_text: 'Final delivery', destination_country: 'JP' });
      expect(delivered?.expected_delivery ?? null).toBeNull();
      expect(delivered).not.toHaveProperty('tracking_provider');
      // A wall clock that can be before the carrier's newest scan moves no state of the same rank.
      const unsure = fill(own, { local_time: '2026-01-05T11:00:00', stage: 'customs', description: 'Held by customs' });
      expect(unsure).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Left the sorting centre' });
      expect(listed(unsure)?.[0]).toEqual(['2026-01-05T11:00:00', 'UPU']);
      // Nor does a late upload move a final stage.
      const final = { ...own, status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
        events: [scan('2026-01-05T09:30:20+08:00', 'delivered', 'Delivered')] } satisfies CarrierResult;
      expect(fill(final, scan('2026-01-06T09:00:00+08:00', 'in_transit'))).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered' });
    });

    it('take a delivery no zone dates, or one a late upload follows', () => {
      // Hours later in any zone of the country it was delivered in, though its wall clock shows less than the carrier's.
      const delivery: CarrierEvent = { local_time: '2026-01-05T08:00:00', stage: 'delivered', description: 'Final delivery' };
      const undated = fill(own, delivery);
      expect(listed(undated)?.[0]).toEqual(['2026-01-05T08:00:00', 'UPU']);
      expect(undated).toMatchObject({ current_stage: 'delivered', last_status_text: 'Final delivery', last_update: null, last_update_local: '2026-01-05T08:00:00' });
      const late = fill(own, scan('2026-01-05T08:00:00+08:00', 'delivered', 'Final delivery'));
      expect(listed(late)?.slice(0, 2)).toEqual([['2026-01-05T09:30:20+08:00', undefined], ['2026-01-05T08:00:00+08:00', 'UPU']]);
      expect(late).toMatchObject({ current_stage: 'delivered', last_status_text: 'Final delivery' });
      // Days later, or out for delivery again, the parcel was not delivered.
      expect(fill(own, scan('2026-01-03T08:00:00+08:00', 'delivered'))).toMatchObject({ current_stage: 'in_transit' });
      const again = { ...own, current_stage: 'out_for_delivery', events: [scan('2026-01-05T09:30:20+08:00', 'out_for_delivery')] };
      expect(fill(again, scan('2026-01-05T08:00:00+08:00', 'delivered'))).toMatchObject({ current_stage: 'out_for_delivery' });
      // A row of the carrier's stage that no zone dates leaves the carrier's state and its clock.
      expect(fill(own, { local_time: '2026-01-06T11:00:00', stage: 'in_transit', description: 'Departure' }))
        .toMatchObject({ last_status_text: 'Left the sorting centre', last_update: own.last_update });
    });

    it('list a delivery once, and a scan the carrier dates by its day', () => {
      const final = { ...own, status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered' } satisfies CarrierResult;
      const daily = { ...final, last_update: null, events: [scan('2026-01-05', 'delivered'), scan('2026-01-03', 'in_transit')] };
      const filled = fill(daily, { local_time: '2026-01-05T14:05:00', stage: 'delivered', description: 'Final delivery' },
        { local_time: '2026-01-05T09:00:00', stage: 'failed_attempt', description: 'Attempt' },
        { local_time: '2026-01-03T09:00:00', stage: 'in_transit', description: 'Arrival' });
      expect(listed(filled)).toEqual([['2026-01-05', undefined], ['2026-01-05T09:00:00', 'UPU'], ['2026-01-03', undefined]]);
      // On another clock than the office's.
      const moved = { ...final, events: [scan('2026-01-06T05:00:00+08:00', 'delivered')] };
      expect(fill(moved, { local_time: '2026-01-05T14:00:00', stage: 'delivered', description: 'Final delivery' })).toBeNull();
    });

    it('match a row no zone dates by the minute of its hour', () => {
      const round = { ...own, events: [scan('2026-01-05T13:23:02+00:00', 'out_for_delivery')] };
      expect(fill(round, { local_time: '2026-01-05T10:23:00', stage: 'out_for_delivery' })).toBeNull();
      expect(listed(fill(round, { local_time: '2026-01-05T10:24:00', stage: 'out_for_delivery' }))).toHaveLength(2);
      expect(listed(fill(round, { local_time: '2026-01-04T10:23:00', stage: 'out_for_delivery' }))).toHaveLength(2);
    });

    it('match a scan at its instant before one at its wall clock', () => {
      const filled = fill(own, scan('2026-01-05T09:30:20+01:00', 'in_transit', 'Arrival'), scan('2026-01-05T09:30:20+08:00', 'in_transit', 'Departure'));
      expect(listed(filled)?.slice(0, 2)).toEqual([['2026-01-05T09:30:20+01:00', 'UPU'], ['2026-01-05T09:30:20+08:00', undefined]]);
      expect(listed(filled)).toHaveLength(4);
    });

    it('match a scan in its own stage before one of the same rung at its minute', () => {
      const arrived = { ...own, events: [scan('2026-01-05T17:00:00+08:00', 'in_transit', 'Arrived in destination country')] };
      const rows = [scan('2026-01-05T10:00:00+01:00', 'customs', 'Presented to customs'), scan('2026-01-05T10:00:00+01:00', 'in_transit', 'Arrival')];
      expect(fill(arrived, ...rows)?.events?.map(({ description }) => description)).toEqual(['Presented to customs', 'Arrived in destination country']);
      expect(fill(arrived, ...rows.reverse())?.events?.map(({ description }) => description)).toEqual(['Arrived in destination country', 'Presented to customs']);
    });

    it('keep the register\'s order around a row no zone dates', () => {
      const released = { ...own, events: [scan('2026-01-05T09:19:00+08:00', 'in_transit', 'Released by customs')] };
      expect(listed(fill(released, { local_time: '2026-01-04T21:26:00', stage: 'in_transit', description: 'Arrival at delivery office' },
        scan('2026-01-04T19:38:00-07:00', 'in_transit', 'Departure'), scan('2026-01-03T19:38:00-07:00', 'in_transit', 'Arrival'))))
        .toEqual([['2026-01-04T21:26:00', 'UPU'], ['2026-01-04T19:38:00-07:00', 'UPU'], ['2026-01-05T09:19:00+08:00', undefined], ['2026-01-03T19:38:00-07:00', 'UPU']]);
      // Nor is a scan older than the row under it in the register that row's copy, whatever their minutes.
      const left = { ...own, events: [scan('2026-01-04T09:00:00+08:00', 'in_transit', 'Left Shanghai')] };
      expect(listed(fill(left, { local_time: '2026-01-04T13:00:00', stage: 'in_transit', description: 'Arrival at delivery office' },
        scan('2026-01-04T08:30:00-07:00', 'in_transit', 'Departure')))).toHaveLength(3);
    });

    it('take a later stage of the same rung from a carrier that gives its wall clock too', () => {
      const held = { ...own, current_stage: 'customs', last_update: '2026-01-05T05:00:00+08:00', last_update_local: '2026-01-05T05:00:00',
        events: [{ ...scan('2026-01-05T05:00:00+08:00', 'customs'), local_time: '2026-01-05T05:00:00' }] } satisfies CarrierResult;
      expect(fill(held, scan('2026-01-05T15:30:00+01:00', 'in_transit', 'Arrival at delivery office')))
        .toMatchObject({ current_stage: 'in_transit', last_status_text: 'Arrival at delivery office' });
      // An older status, or one the carrier has a newer clock for, stays.
      expect(fill({ ...held, last_update: '2026-01-05T23:00:00+08:00' }, scan('2026-01-05T15:30:00+01:00', 'in_transit'))).toMatchObject({ current_stage: 'customs' });
    });

    describe('after a return the carrier told, which the register does not name', () => {
      const back = { ...own, current_stage: 'exception', last_status_text: 'Return to sender', last_update: '2026-01-05T15:00:00+08:00',
        events: [{ ...scan('2026-01-05T15:00:00+08:00', 'exception', 'Return to sender'), return_state: 'under_way' }] } satisfies CarrierResult;
      const row = (time: string, stage: string, provider_code: string, location: string): CarrierEvent => ({ ...scan(time, stage), provider_code, location });
      const left = row('2026-01-06T10:00:00+09:00', 'in_transit', 'EMC', 'JPKWSA');
      const newest = (result: CarrierResult | null) => {
        const { current_stage, events } = resolveResult(result);
        return [current_stage, events[0]!.stage, events[0]!.return_state];
      };

      it('read its rows as the way back', () => {
        const under = fill(back, left);
        expect(newest(under)).toEqual(['exception', 'exception', 'under_way']);
        expect(under).toMatchObject({ last_status_text: 'Return to sender' });
        expect(newest(fill(back, row('2026-01-06T10:00:00+09:00', 'exception', 'EDX', 'JPKWSA')))).toEqual(['exception', 'exception', 'under_way']);
        // The sender's own round and wait call no recipient, and the item is returned in the end; the town's name tells the office too.
        const home = row('2026-01-16T10:00:00+08:00', 'in_transit', 'EMD', 'Shanghai, CN');
        expect(newest(fill(back, row('2026-01-18T10:00:00+08:00', 'ready_for_pickup', 'EDH', '200000'), home))).toEqual(['exception', 'exception', 'under_way']);
        const ended = fill(back, row('2026-01-18T10:00:00+08:00', 'delivered', 'EMI', '200000'), home, left);
        expect(newest(ended)).toEqual(['returned', 'returned', undefined]);
        expect(ended).toMatchObject({ status: 'exception', last_update: '2026-01-18T10:00:00+08:00' });
        expect(ended?.events?.map(({ stage }) => stage)).toEqual(['returned', 'exception', 'exception', 'exception']);
      });

      it('take a round or a wait before the item left for its recipient\'s', () => {
        const wait = row('2026-01-08T10:00:00+09:00', 'ready_for_pickup', 'EDH', '100-0001');
        expect(newest(fill(back, wait, row('2026-01-07T10:00:00+09:00', 'failed_attempt', 'EMH', '100-0001')))).toEqual(['ready_for_pickup', 'ready_for_pickup', undefined]);
        expect(newest(fill(back, { ...wait, stage: 'delivered', provider_code: 'EMI' }))).toEqual(['delivered', 'delivered', undefined]);
        // Sent back after all, it is on that way again.
        const gone = { ...left, time: '2026-01-10T10:00:00+09:00' };
        expect(newest(fill(back, gone, wait))).toEqual(['exception', 'exception', 'under_way']);
        expect(newest(fill(back, row('2026-01-18T10:00:00+08:00', 'delivered', 'EMI', '200000'), gone, wait))).toEqual(['returned', 'returned', undefined]);
        // A departure from the issuer's own office is no way back to it.
        expect(newest(fill(back, wait, row('2026-01-06T10:00:00+08:00', 'in_transit', 'EMC', 'CNSHAA')))).toEqual(['ready_for_pickup', 'ready_for_pickup', undefined]);
      });
    });

    it('tell by the last border before the carrier\'s scan whether the item is on the way back already', () => {
      const back = { ...own, current_stage: 'exception', last_status_text: 'Return to sender', last_update: '2026-01-15T15:00:00+08:00',
        events: [{ ...scan('2026-01-15T15:00:00+08:00', 'exception', 'Return to sender'), return_state: 'under_way' }] } satisfies CarrierResult;
      const row = (day: string, stage: string, provider_code: string, location: string): CarrierEvent => ({ ...scan(`2026-01-${day}T10:00:00+08:00`, stage), provider_code, location });
      const [received, abroad, gone] = [row('18', 'delivered', 'EMI', '200000'), row('05', 'in_transit', 'EMD', 'JPKWSA'), row('12', 'in_transit', 'EMC', 'JPKWSA')];
      expect(resolveResult(fill(back, received, gone, abroad)).current_stage).toBe('returned');
      expect(resolveResult(fill(back, received, abroad)).current_stage).toBe('delivered');
      // An item posted abroad under the number of the post that delivers it: its arrival there is no way back.
      expect(resolveResult(fill(back, received, row('05', 'in_transit', 'EMD', 'CNSHAA'), row('02', 'in_transit', 'EMC', 'JPKWSA'))).current_stage).toBe('delivered');
    });

    it('match a day the carrier tells alone with the first row of that day', () => {
      const daily = { ...own, last_update: null, events: [scan('2026-01-05', 'in_transit', 'Arrived in the country')] };
      expect(fill(daily, { local_time: '2026-01-05T16:00:00', stage: 'in_transit', description: 'Departure' },
        { local_time: '2026-01-05T09:30:00', stage: 'in_transit', description: 'Arrival' })?.events?.map(({ description }) => description))
        .toEqual(['Departure', 'Arrived in the country']);
      // The rows the register has before a scan told by its day are under it.
      const released = { ...own, last_update: null, events: [scan('2026-01-05', 'in_transit', 'Released from customs')] };
      expect(fill(released, scan('2026-01-05T13:00:00+02:00', 'in_transit', 'Departure'), scan('2026-01-05T11:30:00+02:00', 'customs', 'Held by customs'),
        scan('2026-01-04T09:00:00+02:00', 'in_transit', 'Arrival'))?.events?.map(({ description }) => description))
        .toEqual(['Released from customs', 'Held by customs', 'Arrival']);
    });

    it('join a summary\'s own scans, which is then a truncated history', () => {
      const joined = fill({ ...own, history_truncated: false, summary_only: true, events: [own.events![0]!] }, scan('2026-01-01T10:00:00+08:00', 'accepted'));
      expect(listed(joined)).toHaveLength(2);
      expect(joined).toMatchObject({ history_truncated: true });
      expect(joined).not.toHaveProperty('summary_only');
    });

    it('keep one row per scan and leave an earlier item\'s out', () => {
      // Two rows of one minute are two scans: only one is the carrier's.
      const twice = fill(own, scan('2026-01-04T20:00:00+08:00', 'in_transit', 'Returned from customs'), scan('2026-01-04T20:00:00+08:00', 'in_transit', 'Departure'));
      expect(listed(twice)).toHaveLength(4);
      expect(fill(own, scan('2025-01-04T20:00:00+08:00', 'delivered'), scan('2025-01-01T20:00:00+08:00', 'accepted'))).toBeNull();
    });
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
