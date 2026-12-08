import { describe, expect, it } from 'vitest';
import { normalizeCarrierResult } from './index.js';
import { unreadEstimates } from './unread.js';

describe('unread estimates', () => {
  it('names the fields a reply fills, by their path, and none it leaves empty', () => {
    expect(unreadEstimates({
      edtStartTime: '2026-03-04 09:00', 'orderDates.max': { day: '2026-03-05' }, slot: ['', '10:00'], minutes: 90,
      empty: '  ', none: null, missing: undefined, off: false, zero: 0, list: [], record: { start: null, end: '' },
      dotnet: '0001-01-01T00:00:00', dotnetDay: '0001-01-01',
    })).toEqual({ unread_estimates: ['edtStartTime', 'orderDates.max', 'slot', 'minutes'],
      unread_estimate_values: { edtStartTime: '2026-03-04 09:00', minutes: 90 } });
    expect(unreadEstimates({ timeWindow: null })).toEqual({});
    // A name that is no path into a reply is left out, and at most eight are named.
    expect(unreadEstimates({ 'not a path': 'x', '9lives': 'x' })).toEqual({});
    const many = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`field${index}`, 'x']));
    expect(unreadEstimates(many).unread_estimates).toHaveLength(8);
    expect(Object.keys(unreadEstimates(many).unread_estimate_values ?? {})).toHaveLength(8);
  });

  it('gives the value of a named field that is a number, a boolean or short text, and only names the others', () => {
    expect(unreadEstimates({ 'timeWindow.minutesAway': 12, 'timeWindow.stopsAway': 3, 'timeWindow.onTimeStatus': ' ON_TIME ', late: true,
      note: 'x'.repeat(65), window: { start: '09:00' }, slots: ['10:00'] }))
      .toEqual({ unread_estimates: ['timeWindow.minutesAway', 'timeWindow.stopsAway', 'timeWindow.onTimeStatus', 'late', 'note', 'window', 'slots'],
        unread_estimate_values: { 'timeWindow.minutesAway': 12, 'timeWindow.stopsAway': 3, 'timeWindow.onTimeStatus': 'ON_TIME', late: true } });
    expect(unreadEstimates({ window: { start: '09:00' } })).toEqual({ unread_estimates: ['window'] });
  });

  it('keeps a result’s names once each, and drops a list that names nothing a reply can hold', () => {
    expect(normalizeCarrierResult({ status: 'in_transit', unread_estimates: ['timeWindow', 'timeWindow', 7, 'a b', 'slot'] }).unread_estimates)
      .toEqual(['timeWindow', 'slot']);
    expect(normalizeCarrierResult({ status: 'in_transit', unread_estimates: [] })).not.toHaveProperty('unread_estimates');
    expect(normalizeCarrierResult({ status: 'in_transit', unread_estimates: 'timeWindow' })).not.toHaveProperty('unread_estimates');
  });

  it('keeps a result’s values under the fields it names, and drops any in another shape', () => {
    expect(normalizeCarrierResult({ status: 'in_transit', unread_estimates: ['minutesAway', 'stopsAway', 'status', 'slot', 'late'],
      unread_estimate_values: { minutesAway: 12, stopsAway: NaN, status: ' ON_TIME ', slot: { start: '09:00' }, late: false, other: 4 } })
      .unread_estimate_values).toEqual({ minutesAway: 12, status: 'ON_TIME', late: false });
    expect(normalizeCarrierResult({ status: 'in_transit', unread_estimate_values: { minutesAway: 12 } })).not.toHaveProperty('unread_estimate_values');
    expect(normalizeCarrierResult({ status: 'in_transit', unread_estimates: ['minutesAway'], unread_estimate_values: [12] }))
      .not.toHaveProperty('unread_estimate_values');
    expect(normalizeCarrierResult({ status: 'in_transit', unread_estimates: ['note'], unread_estimate_values: { note: 'x'.repeat(65) } }))
      .not.toHaveProperty('unread_estimate_values');
  });
});
