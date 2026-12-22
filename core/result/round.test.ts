import { describe, expect, it } from 'vitest';
import { finishAdapterAnswer } from '../adapter/run.js';
import { sameInstantIdentityPolicy } from '../catalog/eventIdentity.js';
import { sameUspsRound, uspsRoundDelivery } from './round.js';

const scan = (time: string, description: string, location = 'EXAMPLE CITY, NY 10001', more = {}) =>
  ({ time, description, location, stage: /^out/i.test(description) ? 'out_for_delivery' : /^delivered/i.test(description) ? 'delivered' : 'in_transit', ...more });
const answer = (events: unknown[], more = {}) => finishAdapterAnswer('jcex', { stage: 'out_for_delivery', events, ...more });
const ROUND = '2026-12-10T06:10:00-05:00';
const BY = 'Out for Delivery, Expected Delivery by 9:00pm';
const BETWEEN = 'Out for Delivery, Expected Delivery Between 8:30am and 12:30pm';

describe('a USPS round a line copies', () => {
  it('promises its scan\'s day, or the slot it names on that day', () => {
    expect(uspsRoundDelivery(BY, '2026-12-10')).toBe('2026-12-10');
    expect(uspsRoundDelivery(BETWEEN, '2026-12-10')).toBe('2026-12-10 08:30–12:30');
  });

  it('is listed once, with the first promise given, when one minute has it with several and without any', () => {
    const { events } = answer([scan(ROUND, 'Out for Delivery'), scan(ROUND, BETWEEN), scan(ROUND, BY, 'EXAMPLE CITY,NY'),
      scan('2026-12-09T20:00:00-05:00', 'Departed USPS Facility')]);
    expect(events?.map(({ description }) => description)).toEqual([BETWEEN, 'Departed USPS Facility']);
  });

  it('keeps rounds of two days or two towns, and two copies without a promise in two places', () => {
    const rounds = [scan(ROUND, BY), scan('2026-12-09T06:10:00-05:00', 'Out for Delivery'), scan(ROUND, 'Out for Delivery', 'OTHER CITY, NY 10002')];
    expect(answer(rounds).events).toHaveLength(3);
    expect(sameUspsRound({ description: 'Out for Delivery' }, { description: 'Out for Delivery' })).toBe(false);
  });

  it('gives the delivery it promises while the parcel is still on it', () => {
    expect(answer([scan(ROUND, BETWEEN), scan(ROUND, 'Out for Delivery')]).expected_delivery).toBe('2026-12-10 08:30–12:30');
    expect(answer([scan(ROUND, BY)]).expected_delivery).toBe('2026-12-10');
    expect(answer([scan(ROUND, BY)], { expected_delivery: '2026-12-11' }).expected_delivery).toBe('2026-12-11');
    // Delivered since, or dated on a clock that is not the round's own.
    expect(answer([scan('2026-12-10T10:00:00-05:00', 'Delivered, In/At Mailbox'), scan(ROUND, BY)], { stage: 'delivered' }).expected_delivery).toBeUndefined();
    expect(answer([scan('2026-12-10T19:10:00+08:00', BY)]).expected_delivery).toBeUndefined();
  });

  it('takes over the row stored with another promise, or with none, whichever carrier lists it', () => {
    const row = (description: string, location = 'EXAMPLE CITY, NY') => ({ stage: 'out_for_delivery', description, location, providerCode: '' });
    for (const carrier of ['shouwu', 'jcex', 'kun-express']) {
      const matches = sameInstantIdentityPolicy(carrier, { supportsScanMatching: true })?.matches;
      expect(matches?.(row('Out for Delivery'), row(BETWEEN)), carrier).toBe(true);
      expect(matches?.(row(BY), row(`${BETWEEN} -> Your item is out for delivery on December 10, 2026 at 6:10 am in EXAMPLE CITY, NY 10001.`)), carrier).toBe(true);
      expect(matches?.(row('Out for Delivery'), row(BETWEEN, 'OTHER CITY, NY')), carrier).toBe(false);
    }
  });
});
