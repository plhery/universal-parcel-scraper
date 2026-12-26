import { describe, expect, it } from 'vitest';
import { pointHours } from './hours.js';

const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
type Range = readonly [number, number];
const entry = (key: 'day' | 'date', value: string, ranges: readonly Range[]) =>
  ({ [key]: value, intervals: ranges.map(([start, end]) => ({ start, end })), isClosed: !ranges.length });
const FULL: Range[] = [[900, 1200], [1400, 1800]];
const week = (own: Record<string, Range[]> = {}) => DAYS.map((day) => entry('day', day, own[day] ?? (day === 'SUNDAY' ? [] : FULL)));
const fortnight = (from: number, own: Record<string, Range[]> = {}) => Array.from({ length: 14 }, (_, index) => {
  const date = new Date(from + index * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
  return entry('date', date, own[date] ?? FULL);
});
const point = (hours: object, more: object = {}) => ({ timezone: 'Europe/Paris', closed: false, hours, ...more });
const TODAY = new Date('2026-12-26T10:00:00Z');
const OPEN = [['09:00', '12:00'], ['14:00', '18:00']];

describe("a post office's hours", () => {
  // Read on Saturday 26 December: the weekdays are that day and the six after it, and the dates begin a week later.
  const office = point({ normalHours: week({ THURSDAY: [[900, 1200]], FRIDAY: [] }), holidayHours: fortnight(Date.UTC(2027, 0, 2), { 20270103: [], 20270105: [] }) });

  it('are its coming days, a public holiday among them, never an ordinary week', () => {
    const hours = pointHours(office, TODAY)!;
    expect(hours).not.toHaveProperty('week');
    expect(Object.keys(hours.days!)).toHaveLength(21);
    expect(hours).toMatchObject({ time_zone: 'Europe/Paris', read_at: '2026-12-26T10:00:00Z', days: {
      '2026-12-26': OPEN, '2026-12-27': [], '2026-12-31': [['09:00', '12:00']], '2027-01-01': [], '2027-01-02': OPEN, '2027-01-05': [], '2027-01-08': OPEN } });
  });

  it("leave out the weekdays of a page that isn't today's or yesterday's", () => {
    expect(Object.keys(pointHours(office, new Date('2026-12-27T10:00:00Z'))!.days!)[0]).toBe('2026-12-26');
    for (const readAt of ['2026-12-28T10:00:00Z', '2026-12-25T10:00:00Z']) {
      expect(Object.keys(pointHours(office, new Date(readAt))!.days!)[0], readAt).toBe('2027-01-02');
    }
    // The day is the one the point has.
    const reunion = pointHours({ ...office, timezone: 'Indian/Reunion' }, new Date('2026-12-25T21:00:00Z'));
    expect(reunion).toMatchObject({ time_zone: 'Indian/Reunion', days: { '2026-12-26': OPEN } });
  });
});

describe("a shop's or a locker's hours", () => {
  it('are its ordinary week, which tells no public holiday', () => {
    expect(pointHours(point({ normalHours: week({ SATURDAY: [[930, 1900]] }), holidayHours: null }), TODAY)).toEqual({ time_zone: 'Europe/Paris', read_at: '2026-12-26T10:00:00Z',
      week: [OPEN, OPEN, OPEN, OPEN, OPEN, [['09:30', '19:00']], []] });
    const day = [['00:00', '24:00']];
    const always = Object.fromEntries(DAYS.map((name) => [name, [[1, 2359]] as Range[]]));
    expect(pointHours(point({ normalHours: week(always), holidayHours: null }), TODAY)?.week).toEqual(Array.from({ length: 7 }, () => day));
  });

  it('keep the few days it names by date beside the week', () => {
    const hours = pointHours(point({ normalHours: week(), holidayHours: [entry('date', '20270101', [])] }), TODAY);
    expect(hours).toMatchObject({ week: [OPEN, OPEN, OPEN, OPEN, OPEN, OPEN, []], days: { '2027-01-01': [] } });
  });
});

it('are none for a point shut for a time, without a zone or in another form', () => {
  const hours = { normalHours: week(), holidayHours: null };
  expect(pointHours(point(hours), TODAY)).not.toBeNull();
  expect(pointHours(point(hours, { closed: true }), TODAY)).toBeNull();
  expect(pointHours(point(hours, { timezone: null }), TODAY)).toBeNull();
  expect(pointHours(point({ monday: { openIntervals: [{ start: '09:00', end: '17:30' }] } }), TODAY)).toBeNull();
  expect(pointHours({ timezone: 'Europe/Paris' }, TODAY)).toBeNull();
  const unread = [{ day: 'MONDAY', isClosed: false, intervals: [] }, { day: 'TUESDAY', isClosed: false, intervals: [{ start: '09h', end: 1200 }] }, entry('day', 'WEDNESDAY', FULL)];
  expect(pointHours(point({ normalHours: unread, holidayHours: null }), TODAY)?.week).toEqual([null, null, OPEN, null, null, null, null]);
});
