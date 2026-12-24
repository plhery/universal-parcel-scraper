import { describe, expect, it } from 'vitest';
import { finishAdapterAnswer } from '../adapter/run.js';
import { sameInstantIdentityPolicy } from '../catalog/eventIdentity.js';
import { sameUspsRound, sameUspsTransit, uspsRoundDelivery } from './round.js';

const scan = (time: string, description: string, location = 'EXAMPLE CITY, NY 10001', more = {}) =>
  ({ time, description, location, stage: /^out/i.test(description) ? 'out_for_delivery' : /^delivered/i.test(description) ? 'delivered' : 'in_transit', ...more });
const answer = (events: unknown[], more = {}) => finishAdapterAnswer('jcex', { stage: 'out_for_delivery', events, ...more });
const ROUND = '2026-12-10T06:10:00-05:00';
const BY = 'Out for Delivery, Expected Delivery by 9:00pm';
const BETWEEN = 'Out for Delivery, Expected Delivery Between 8:30am and 12:30pm';

describe('a USPS transit step a line copies', () => {
  const [ON_TIME, LATE, ALONE] = ['In Transit to Next Facility, Arriving On Time', 'In Transit, Arriving Late', 'In Transit to Next Facility'];
  const LATER = '2026-12-10T18:00:00-05:00';
  const shown = (events: unknown[]) => answer(events, { stage: 'in_transit' }).events?.map(({ description }) => description);

  it('is listed once: the newest scan with its forecast, an earlier one without', () => {
    expect(shown([scan(ROUND, ALONE, ''), scan(ROUND, ON_TIME, ''), scan(ROUND, LATE, '')])).toEqual([ON_TIME]);
    expect(shown([scan(LATER, 'Arrived at USPS Regional Facility'), scan(ROUND, ON_TIME, ''), scan(ROUND, ALONE, ''), scan(ROUND, LATE, '')]))
      .toEqual(['Arrived at USPS Regional Facility', ALONE]);
    // Two forecasts of an earlier step, and one with USPS's sentence after it.
    expect(shown([scan(LATER, 'Arrived at USPS Regional Facility'), scan(ROUND, LATE, ''), scan(ROUND, ON_TIME, '')])).toHaveLength(2);
    expect(shown([scan(ROUND, `${LATE} -> Your package is moving within the USPS network and will arrive later than expected.`, ''), scan(ROUND, ALONE, '')])).toEqual([LATE]);
  });

  it('keeps steps of two instants or two towns, and other scans of the instant', () => {
    expect(shown([scan(LATER, ON_TIME, ''), scan(ROUND, ALONE, '')])).toHaveLength(2);
    expect(shown([scan(ROUND, ON_TIME), scan(ROUND, ALONE, 'OTHER CITY, NY 10002')])).toHaveLength(2);
    expect(shown([scan(ROUND, ON_TIME, ''), scan(ROUND, 'Departed USPS Facility', '')])).toHaveLength(2);
    expect(sameUspsTransit({ description: ALONE }, { description: ALONE })).toBe(false);
    expect(sameUspsTransit({ description: ON_TIME }, { description: 'In Transit' })).toBe(false);
  });

  it('takes over the row stored with another forecast, or with none, whichever carrier lists it', () => {
    const row = (description: string, location = '') => ({ stage: 'in_transit', description, location, providerCode: '' });
    for (const carrier of ['yanwen', 'ydh', 'huahan']) {
      const matches = sameInstantIdentityPolicy(carrier, { supportsScanMatching: true })?.matches;
      expect(matches?.(row(ALONE), row(ON_TIME)), carrier).toBe(true);
      expect(matches?.(row(LATE), row(`${ON_TIME} -> Your package is moving within the USPS network.`)), carrier).toBe(true);
      expect(matches?.(row(ALONE), row('Departed USPS Facility')), carrier).toBe(false);
    }
  });
});

describe('a USPS round a line copies', () => {
  it('promises its scan\'s day, or the slot it names on that day', () => {
    expect(uspsRoundDelivery(BY, '2026-12-10')).toBe('2026-12-10');
    expect(uspsRoundDelivery(BETWEEN, '2026-12-10')).toBe('2026-12-10 08:30–12:30');
    // As a relay writes it, with the town or USPS's longer sentence after it.
    expect(uspsRoundDelivery(`${BETWEEN}, EXAMPLE CITY, CA 90000`, '2026-12-10')).toBe('2026-12-10 08:30–12:30');
    expect(uspsRoundDelivery(`${BY} -> Your item is out for delivery on December 10, 2026 at 6:10 am`, '2026-12-10')).toBe('2026-12-10');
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
    // On Beijing's clock, where a round of the West coast falls on the next day.
    expect(answer([scan('2026-12-10T19:10:00+08:00', BY)]).expected_delivery).toBe('2026-12-10');
    expect(answer([scan('2026-12-11T00:40:00+08:00', BETWEEN)]).expected_delivery).toBe('2026-12-10 08:30–12:30');
    // Delivered since, or dated at an hour no round goes out: a wall clock taken for Beijing's.
    expect(answer([scan('2026-12-10T10:00:00-05:00', 'Delivered, In/At Mailbox'), scan(ROUND, BY)], { stage: 'delivered' }).expected_delivery).toBeUndefined();
    expect(answer([scan('2026-12-10T08:10:00+08:00', BY)]).expected_delivery).toBeUndefined();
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

  it('takes the hours another courier\'s round names, on its scan\'s day there, while the parcel is still on it', () => {
    const out = (time: string, description: string) => ({ time, description, stage: 'out_for_delivery' });
    const INPOST = 'Your parcel is with one of our drivers for delivery (due between 12:52 - 14:52)';
    const expected = (events: unknown[], more = {}) => answer(events, more).expected_delivery;
    expect(expected([out('2026-12-11T17:21:20+08:00', INPOST)])).toBe('2026-12-11 12:52–14:52');
    expect(expected([out('2026-12-18T11:32:00+00:00', 'Your local courier will deliver your parcel between 9:30 and 14:30 today')])).toBe('2026-12-18 09:30–14:30');
    expect(expected([out('2026-12-18T11:32:00+00:00', "We're sorry we've had to reschedule your delivery. Your courier now estimates they'll deliver between 12:30 and 14:30 today")]))
      .toBe('2026-12-18 12:30–14:30');
    expect(expected([out('2026-12-18T01:06:04Z', 'Package will be delivered before 9:00pm (Sampleton, ON)')])).toBe('2026-12-17 21:00');
    // The receipt at the depot that sends the driver out, at the round's own second: listed before the round, not after it.
    const receipt = { time: '2026-12-11T17:21:20+08:00', description: 'We have your parcel', stage: 'in_transit' };
    const earlier = { time: '2026-12-11T08:21:20+08:00', description: 'At your delivery depot', stage: 'in_transit' };
    expect(expected([out('2026-12-11T17:21:20+08:00', INPOST), receipt, earlier])).toBe('2026-12-11 12:52–14:52');
    expect(expected([receipt, out('2026-12-11T17:21:20+08:00', INPOST), earlier])).toBeUndefined();
    // An estimate of the answer's own, a scan since, and a scan dated after the hours it names.
    expect(expected([out('2026-12-11T09:21:20+00:00', INPOST)], { expected_delivery: '2026-12-12' })).toBe('2026-12-12');
    expect(expected([{ time: '2026-12-11T13:21:20+00:00', description: 'Delivered', stage: 'delivered' }, out('2026-12-11T09:21:20+00:00', INPOST)], { stage: 'delivered' })).toBeUndefined();
    expect(expected([out('2026-12-11T17:21:20+00:00', INPOST)])).toBeUndefined();
  });
});
