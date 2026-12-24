import { describe, expect, it } from 'vitest';
import { workingDayAfter } from './workingDays.js';

describe('workingDayAfter', () => {
  it('goes from Friday to Monday, and to Saturday for a courier that delivers then', () => {
    expect(workingDayAfter('2026-05-22', null)).toBe('2026-05-25');
    expect(workingDayAfter('2026-05-22', null, { saturdays: true })).toBe('2026-05-23');
    expect(workingDayAfter('2026-05-20', 'DE')).toBe('2026-05-21');
  });

  it('passes over Christmas and New Year\'s Day', () => {
    // 25 December 2026 is a Friday, 1 January 2027 another.
    expect(workingDayAfter('2026-12-24', 'DE', { saturdays: true })).toBe('2026-12-28');
    expect(workingDayAfter('2026-12-24', 'FR', { saturdays: true })).toBe('2026-12-26');
    expect(workingDayAfter('2026-12-24', 'FR')).toBe('2026-12-28');
    expect(workingDayAfter('2026-12-31', 'DE', { saturdays: true })).toBe('2027-01-02');
    expect(workingDayAfter('2026-12-31', 'JP')).toBe('2027-01-04');
  });

  it('knows each country\'s own holidays, those that move with Easter included', () => {
    expect(workingDayAfter('2027-01-05', 'IT')).toBe('2027-01-07');
    expect(workingDayAfter('2027-01-05', 'DE')).toBe('2027-01-06');
    // Easter Sunday is 28 March 2027 and 16 April 2028.
    expect(workingDayAfter('2027-03-25', 'DE', { saturdays: true })).toBe('2027-03-27');
    expect(workingDayAfter('2027-03-25', 'FR', { saturdays: true })).toBe('2027-03-26');
    expect(workingDayAfter('2027-03-26', 'IT')).toBe('2027-03-30');
    expect(workingDayAfter('2027-05-05', 'DE')).toBe('2027-05-07');
    expect(workingDayAfter('2027-05-14', 'FR')).toBe('2027-05-18');
    expect(workingDayAfter('2028-04-14', 'DE')).toBe('2028-04-18');
    expect(workingDayAfter('2027-03-26', null)).toBe('2027-03-29');
  });

  it('counts several working days', () => {
    expect(workingDayAfter('2026-12-23', 'IT', { count: 3 })).toBe('2026-12-29');
  });
});
