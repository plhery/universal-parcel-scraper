/** The opening hours of a pickup point, as Posti's tracker gets them beside its address. */
import { DateTime } from 'luxon';
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { firstOccurrence } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';

const WEEKDAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
/** The days ahead for which an exception is read. */
const DAYS_AHEAD = 60;

/** One day's openings from all its entries; null when they contradict each other or can't be read. */
function openings(entries: readonly Record<string, unknown>[]): DayHours | null {
  if (!entries.length) return null;
  if (entries.every((entry) => entry.closed === true)) return [];
  if (entries.some((entry) => entry.closed === true)) return null;
  return dayHours(entries.map((entry) => entry.open24h === true ? ['00:00', '24:00'] : [entry.opens, entry.closes]));
}

/**
 * `openingHours` holds an entry for each opening of a weekday, which can hold from or until a date only, and
 * `exceptions` the days that differ, from `validFrom` to `validThrough`. A weekday whose entries change within the
 * coming week, or whose exception can't be read, stays unknown.
 */
export function postiHours(point: unknown, zone: string, readAt: Date): PickupHours | null {
  if (!isRecord(point) || !Array.isArray(point.openingHours) || (point.exceptions != null && !Array.isArray(point.exceptions))) return null;
  const today = DateTime.fromJSDate(readAt, { zone }).startOf('day');
  const date = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? firstOccurrence(DateTime.fromISO(value, { zone })) : null;
  const ordinary = point.openingHours.filter(isRecord);
  const week = WEEKDAYS.map((weekday, index): DayHours | null => {
    const day = today.plus({ days: (index + 8 - today.weekday) % 7 });
    const entries = ordinary.filter((entry) => entry.dayOfWeek === weekday);
    if (entries.some((entry) => [entry.validFrom, entry.validThrough].some((value) => value != null && !date(value)?.isValid))) return null;
    return openings(entries.filter((entry) => (entry.validFrom == null || date(entry.validFrom)! <= day) && (entry.validThrough == null || date(entry.validThrough)! >= day)));
  });
  // Seven days closed are a point without hours, not one that never opens.
  if (!week.some((day) => day?.length)) return null;
  const changed = new Map<string, Record<string, unknown>[]>();
  for (const exception of point.exceptions ?? []) {
    const from = isRecord(exception) ? date(exception.validFrom) : null;
    const through = isRecord(exception) && exception.validThrough != null ? date(exception.validThrough) : from;
    // An exception nobody can date may fall on any day.
    if (!isRecord(exception) || !from?.isValid || !through?.isValid) return null;
    for (let day = from < today ? today : from; day <= through && day < today.plus({ days: DAYS_AHEAD }); day = day.plus({ days: 1 })) {
      const key = day.toISODate()!;
      changed.set(key, [...changed.get(key) ?? [], exception]);
    }
  }
  const days: Record<string, DayHours> = {};
  for (const [day, entries] of changed) {
    const read = openings(entries);
    if (read) days[day] = read;
    else if (date(day)! < today.plus({ days: 7 })) week[date(day)!.weekday - 1] = null;
  }
  return pickupHours({ time_zone: zone, read_at: readAt.toISOString(), week, days });
}
