/** The opening hours on a point's page of La Poste's locator. */
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { DateTime } from 'luxon';
import { isRecord } from '../../core/types.js';

// The page's `hours` has two lists. A post office's `holidayHours` names a fortnight of days by their date, and its
// `normalHours` is no ordinary week but the seven days before them, a public holiday or a closure among them written
// into its weekday: the page heads them "Des 7 prochains jours" and "Des jours suivants". A shop's or a locker's page
// has no `holidayHours`: its `normalHours` is the ordinary week, which says nothing about a public holiday.
const WEEKDAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
/** This many days in a row are a post office's coming days, not the few exceptions of a shop. */
const DAYS_IN_A_ROW = 7;

/** 900 is 9:00 and 1 is 0:01. */
const clock = (value: unknown): string | null => typeof value === 'number' && Number.isInteger(value) && value >= 0
  ? `${Math.floor(value / 100)}:${String(value % 100).padStart(2, '0')}` : null;

function openings(entry: unknown): DayHours | null {
  if (!isRecord(entry) || !Array.isArray(entry.intervals)) return null;
  if (entry.isClosed === true) return [];
  return entry.intervals.length ? dayHours(entry.intervals.map((range) => isRecord(range) ? [clock(range.start), clock(range.end)] : [null, null])) : null;
}

export function pointHours(profile: Record<string, unknown>, readAt: Date): PickupHours | null {
  // `closed` is a point shut for a time, whose parcels another one hands out.
  if (profile.closed === true || !isRecord(profile.hours) || typeof profile.timezone !== 'string') return null;
  const listed = Array.isArray(profile.hours.normalHours) ? profile.hours.normalHours : [];
  const week = WEEKDAYS.map((weekday) => openings(listed.find((entry) => isRecord(entry) && entry.day === weekday)));
  const dated = (Array.isArray(profile.hours.holidayHours) ? profile.hours.holidayHours : []).flatMap((entry: unknown) => {
    const day = isRecord(entry) && typeof entry.date === 'string' ? DateTime.fromFormat(entry.date, 'yyyyMMdd', { zone: 'utc' }) : null;
    return day?.isValid ? [{ day, hours: openings(entry) }] : [];
  }).sort((left, right) => left.day.toMillis() - right.day.toMillis());
  const days = Object.fromEntries(dated.flatMap(({ day, hours }) => hours ? [[day.toISODate(), hours]] : []));
  const [first] = dated;
  const inARow = dated.length >= DAYS_IN_A_ROW && dated.every(({ day }, index) => day.equals(first!.day.plus({ days: index })));
  const base = { time_zone: profile.timezone, read_at: readAt.toISOString() };
  // A week closed on all seven days is a shop's that is away or gave no hours, not one that never opens.
  if (!inARow) return pickupHours({ ...base, ...(week.some((day) => day?.length) ? { week } : {}), days });
  // The seven days before the first, if today is among their first two: an older page's weekdays stand for days gone by.
  const today = DateTime.fromJSDate(readAt, { zone: profile.timezone }).toISODate();
  const start = first!.day.minus({ days: 7 });
  if (start.toISODate() === today || start.plus({ days: 1 }).toISODate() === today) {
    for (let index = 0; index < 7; index += 1) {
      const day = start.plus({ days: index });
      const hours = week[day.weekday - 1];
      if (hours) days[day.toISODate()] = hours;
    }
  }
  return pickupHours({ ...base, days });
}
