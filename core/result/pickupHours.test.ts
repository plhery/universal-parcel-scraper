import { describe, expect, it } from 'vitest';
import { normalizeCarrierResult } from './index.js';
import { dayHours, pickupHours, pointTimeZone } from './pickupHours.js';
import { resolveResult } from './resolve.js';

const READ = '2026-12-28T08:00:00Z';
const WEEKDAY = [['09:00', '12:00'], ['14:00', '18:00']];

describe("a day's openings", () => {
  it('come in order, whatever way the carrier writes its clock', () => {
    expect(dayHours([['14:00:00', '18:00:00'], ['9:00', '12:00']])).toEqual(WEEKDAY);
    expect(dayHours([])).toEqual([]);
  });

  it('join where one begins as the other ends', () => {
    expect(dayHours([['08:00', '12:00'], ['12:00', '20:00']])).toEqual([['08:00', '20:00']]);
  });

  it('last to midnight when they end at it or a minute before', () => {
    for (const range of [['00:01', '23:59'], ['00:00', '24:00'], ['00:00:00', '23:59:00']] as const) expect(dayHours([range])).toEqual([['00:00', '24:00']]);
    expect(dayHours([['18:00', '00:00']])).toEqual([['18:00', '24:00']]);
  });

  it('are unknown when one cannot be read, ends before it begins, overlaps another or runs from midnight to midnight', () => {
    for (const ranges of [[['9h', '12:00']], [['09:00', null]], [['09:60', '12:00']], [['22:00', '02:00']], [['09:00', '25:00']], [['09:00', '14:00'], ['13:00', '18:00']],
      [['00:00', '00:00']]] as const) expect(dayHours(ranges), JSON.stringify(ranges)).toBeNull();
  });
});

describe("a point's hours", () => {
  it('keep the days that can be read', () => {
    expect(pickupHours({ time_zone: 'Europe/Paris', read_at: '2026-12-28T09:00:00+01:00', note: 'unread',
      week: [WEEKDAY, [['18:00', '09:00']], null, [], 'closed', WEEKDAY, []],
      days: { '2027-01-01': [], '2026-12-31': [['09:00', '12:00']], '2026-02-30': [], tomorrow: [], '2027-01-02': 'closed' } })).toEqual({
      time_zone: 'Europe/Paris', read_at: '2026-12-28T09:00:00+01:00', week: [WEEKDAY, null, null, [], null, WEEKDAY, []],
      days: { '2026-12-31': [['09:00', '12:00']], '2027-01-01': [] },
    });
  });

  it('say nothing without a zone, the time they were read or a day', () => {
    const week = Array.from({ length: 7 }, () => WEEKDAY);
    expect(pickupHours({ time_zone: 'Europe/Paris', read_at: READ, week })).not.toBeNull();
    for (const hours of [{ read_at: READ, week }, { time_zone: 'Europe/Nowhere', read_at: READ, week }, { time_zone: 'Europe/Paris', week },
      { time_zone: 'Europe/Paris', read_at: '2026-12-28T08:00:00', week }, { time_zone: 'Europe/Paris', read_at: READ },
      { time_zone: 'Europe/Paris', read_at: READ, week: week.slice(1) }, { time_zone: 'Europe/Paris', read_at: READ, week: week.map(() => null) }, null, 'daily']) {
      expect(pickupHours(hours), JSON.stringify(hours)).toBeNull();
    }
  });

  it('are on the clock of the place, islands included', () => {
    expect([['FR', '75001'], ['DE', '20095'], ['ES', '28001'], ['ES', '35001'], ['ES', '38001'], ['PT', '1000-001'], ['PT', '9000-001'], ['PT', '9500-001'], ['US', '10001'], ['', '']]
      .map(([country, postcode]) => pointTimeZone(country, postcode))).toEqual(['Europe/Paris', 'Europe/Berlin', 'Europe/Madrid', 'Atlantic/Canary', 'Atlantic/Canary',
      'Europe/Lisbon', 'Atlantic/Madeira', 'Atlantic/Azores', null, null]);
  });
});

describe('the hours of the point a parcel waits at', () => {
  const hours = { time_zone: 'Europe/Paris', read_at: READ, days: { '2026-12-28': [['09:00', '12:00']] } };
  const waiting = { status: 'out_for_delivery', current_stage: 'ready_for_pickup', pickup_point: 'Synthetic shop', pickup_hours: hours };

  it('stand beside the point while the parcel waits there', () => {
    expect(normalizeCarrierResult(waiting).pickup_hours).toEqual(hours);
    expect(normalizeCarrierResult({ ...waiting, current_stage: undefined }).pickup_hours).toEqual(hours);
    for (const change of [{ current_stage: 'delivered', status: 'delivered' }, { current_stage: 'in_transit' }, { pickup_point: null }, { pickup_hours: { week: [] } }]) {
      expect(normalizeCarrierResult({ ...waiting, ...change }), JSON.stringify(change)).not.toHaveProperty('pickup_hours');
    }
    const moved = resolveResult({ ...normalizeCarrierResult({ ...waiting, current_stage: undefined }), current_stage: 'delivered' });
    expect(moved).not.toHaveProperty('pickup_hours');
  });
});
