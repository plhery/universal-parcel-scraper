import { describe, expect, it } from 'vitest';
import { normalizeCarrierResult } from './index.js';
import { dayStands, windowEstimate, windowOpens, writtenWindow } from './window.js';

describe('a delivery window', () => {
  it('runs from its first day to its last across days', () => {
    expect(windowEstimate('2026-11-04', '2026-11-06')).toEqual({ expected_delivery_from: '2026-11-04', expected_delivery: '2026-11-06' });
    expect(windowEstimate('2026-11-04 08:00', '2026-11-06 18:00')).toEqual({ expected_delivery_from: '2026-11-04', expected_delivery: '2026-11-06' });
    expect(windowEstimate('2026-06-02T08:00:00+04:00', '2026-06-03T22:00:00+04:00'))
      .toEqual({ expected_delivery_from: '2026-06-02T08:00:00+04:00', expected_delivery: '2026-06-03T22:00:00+04:00' });
  });

  it('is a slot within one day, or its two instants when both state their offset', () => {
    expect(windowEstimate('2026-11-04 08:00', '2026-11-04T17:00:00')).toEqual({ expected_delivery: '2026-11-04 08:00–17:00' });
    expect(windowEstimate('2026-11-04T08:00Z', '2026-11-04T17:00Z')).toEqual({ expected_delivery_from: '2026-11-04T08:00Z', expected_delivery: '2026-11-04T17:00Z' });
    expect(windowEstimate('2026-11-04 10:00', '2026-11-04 10:00')).toEqual({ expected_delivery: '2026-11-04 10:00' });
    expect(windowEstimate('2026-11-04', '2026-11-04 17:00')).toEqual({ expected_delivery: '2026-11-04' });
  });

  it('gives a lone end, or the end of a window that closes before it opens, as its day', () => {
    expect(windowEstimate('2026-11-04 08:00', null)).toEqual({ expected_delivery: '2026-11-04' });
    expect(windowEstimate(undefined, '2026-11-06T18:00:00Z')).toEqual({ expected_delivery: '2026-11-06' });
    expect(windowEstimate('2026-11-06', '2026-11-04')).toEqual({ expected_delivery: '2026-11-04' });
    expect(windowEstimate('2026-11-04 17:00', '2026-11-04 08:00')).toEqual({ expected_delivery: '2026-11-04' });
    expect(windowEstimate('2026-02-30', 'soon')).toEqual({ expected_delivery: null });
  });

  it('opens when its start comes before its end', () => {
    expect(windowOpens('2026-11-04', '2026-11-06')).toBe(true);
    expect(windowOpens('2026-11-04', '2026-11-06 08:00–12:00')).toBe(true);
    expect(windowOpens('2026-11-04T08:00:00+01:00', '2026-11-04T08:30:00+02:00')).toBe(false);
    expect(windowOpens('2026-11-06', '2026-11-04')).toBe(false);
    expect(windowOpens('2026-11-04', null)).toBe(false);
  });

  it('written as one text across days gives its two ends', () => {
    expect(writtenWindow('2026-11-04 08:00–2026-11-06 18:00')).toEqual({ expected_delivery_from: '2026-11-04', expected_delivery: '2026-11-06' });
    expect(writtenWindow('2026-11-04 08:00–2026-11-04 18:00')).toEqual({ expected_delivery: '2026-11-04 08:00–18:00' });
    expect(writtenWindow('2026-11-04 08:00–18:00')).toBeNull();
  });
});

describe('a day the carrier still names', () => {
  const stands = (day: string, ...newestFirst: [day: string | null, stage?: string][]) =>
    dayStands(day, newestFirst.map(([on, stage]) => ({ on, stage })), ({ on }) => on);

  it('stands once it has passed without a visit', () => {
    expect(stands('2026-11-05', ['2026-11-06', 'in_transit'])).toBe(true);
    expect(stands('2026-11-05', ['2026-11-06', 'out_for_delivery'], ['2026-11-04', 'in_transit'])).toBe(true);
    expect(stands('2026-11-05', ['2026-11-06', 'exception'], ['2026-11-03', 'failed_attempt'])).toBe(true);
    expect(stands('2026-11-05')).toBe(true);
  });

  it('is over with the visit missed on it or later, and with the wait at a point, also once the parcel moves again', () => {
    for (const stage of ['failed_attempt', 'ready_for_pickup']) {
      expect(stands('2026-11-05', ['2026-11-05', stage]), stage).toBe(stage === 'ready_for_pickup');
      expect(stands('2026-11-05', ['2026-11-06', stage]), stage).toBe(false);
      expect(stands('2026-11-05', ['2026-11-07', 'in_transit'], ['2026-11-05', stage]), stage).toBe(false);
      expect(stands('2026-11-05', ['2026-11-07', 'out_for_delivery'], ['2026-11-06', stage]), stage).toBe(false);
      expect(stands('2026-11-05', ['2026-11-07', 'in_transit'], [null, stage]), stage).toBe(false);
      expect(stands('2026-11-08', ['2026-11-07', 'in_transit'], ['2026-11-05', stage]), stage).toBe(true);
    }
  });

  it('is over when it fell in a wait at a point or after a delivery, until the parcel moved again', () => {
    for (const stage of ['ready_for_pickup', 'delivered']) {
      const held: [string, string] = ['2026-11-04', stage];
      expect(stands('2026-11-06', ['2026-11-12', 'exception'], held), stage).toBe(false);
      expect(stands('2026-11-06', ['2026-11-12'], held), stage).toBe(false);
      // Taken in again is not on its way yet.
      for (const [day, late] of [['2026-11-06', false], ['2026-11-09', false], ['2026-11-11', true]] as const) {
        expect(stands(day, ['2026-11-12', 'in_transit'], ['2026-11-10', 'out_for_delivery'], ['2026-11-08', 'accepted'], ['2026-11-07', 'exception'], held), `${stage} ${day}`).toBe(late);
      }
      expect(stands('2026-11-13', ['2026-11-12', 'exception'], held), stage).toBe(true);
    }
  });

  it('is over with what a carrier says ends it', () => {
    const scans = [{ on: '2026-11-07', stage: 'in_transit' }, { on: '2026-11-06', stage: 'exception' }];
    expect(dayStands('2026-11-05', scans, ({ on }) => on)).toBe(true);
    expect(dayStands('2026-11-05', scans, ({ on }) => on, ({ stage }) => stage === 'exception')).toBe(false);
    // The missed visit ends it all the same.
    const missed = [{ on: '2026-11-07', stage: 'in_transit' }, { on: '2026-11-05', stage: 'failed_attempt' }];
    expect(dayStands('2026-11-05', missed, ({ on }) => on, ({ stage }) => stage === 'exception')).toBe(false);
  });
});

describe('a result estimate', () => {
  it("is nothing when the carrier's database holds an empty date", () => {
    for (const empty of ['1901-01-01', '1900-01-01T00:00:00Z', '0001-01-01']) {
      expect(normalizeCarrierResult({ status: 'in_transit', expected_delivery: empty }).expected_delivery, empty).toBeNull();
      const alone = normalizeCarrierResult({ status: 'in_transit', expected_delivery: '2026-11-06', expected_delivery_from: empty });
      expect(alone.expected_delivery, empty).toBe('2026-11-06');
      expect(alone.expected_delivery_from, empty).toBeUndefined();
    }
  });

  it('keeps a start that opens a window with the estimate and drops one alone or after it', () => {
    expect(normalizeCarrierResult({ expected_delivery_from: '2026-11-04', expected_delivery: '2026-11-06' }))
      .toMatchObject({ expected_delivery_from: '2026-11-04', expected_delivery: '2026-11-06' });
    expect(normalizeCarrierResult({ expected_delivery_from: '2026-11-04', expected_delivery: null })).not.toHaveProperty('expected_delivery_from');
    expect(normalizeCarrierResult({ expected_delivery_from: '2026-11-07', expected_delivery: '2026-11-06' })).not.toHaveProperty('expected_delivery_from');
  });

  it('reads a window across days written as one text as its two ends', () => {
    expect(normalizeCarrierResult({ expected_delivery: '2026-11-04 08:00–2026-11-06 18:00' }))
      .toMatchObject({ expected_delivery_from: '2026-11-04', expected_delivery: '2026-11-06' });
    expect(normalizeCarrierResult({ expected_delivery: '2026-11-04 08:00–12:00' })).toMatchObject({ expected_delivery: '2026-11-04 08:00–12:00' });
  });
});

it('keeps both instants of a window across the autumn clock change', () => {
  const start = '2026-11-01T01:45:00-04:00', end = '2026-11-01T01:15:00-05:00';
  expect(windowEstimate(start, end)).toEqual({ expected_delivery_from: start, expected_delivery: end });
});
