/** The opening hours of the branch or shop that holds a parcel, in the three ways Meest's replies write a week. */
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';

/** The names the replies give a day, by its place in a week from Monday on. */
const DAYS: ReadonlyMap<string, number> = new Map([
  // Meest's own branches.
  ['пн', 0], ['вт', 1], ['ср', 2], ['чт', 3], ['пт', 4], ['сб', 5], ['нд', 6],
  // Shops of final-mile carriers in France.
  ['mon', 0], ['tue', 1], ['wed', 2], ['thu', 3], ['fri', 4], ['sat', 5], ['sun', 6],
  ['l', 0], ['ma', 1], ['me', 2], ['j', 3], ['v', 4], ['s', 5], ['d', 6],
]);
/** "Пн-Пт 08:00-20:00", "MON='08:00-20:00'" and "L/Ma/Me 8-20". */
const ENTRY = /^(\p{L}+(?:[-/]\p{L}+)*)(?: |=)'?([\d:-]+)'?$/u;
const RANGE = /^(\d{1,2})(?::(\d{2}))?-(\d{1,2})(?::(\d{2}))?$/;
/** How the replies write a day the branch stays closed. */
const CLOSED = '--:-----:--';

/** The days an entry is about: one, a run ("Пн-Пт") or a list ("L/Ma/Me"). */
function daysOf(names: string): number[] | null {
  const days = names.toLowerCase().split(/[-/]/).map(name => DAYS.get(name));
  if (!days.every((day): day is number => day !== undefined)) return null;
  if (!names.includes('-')) return days;
  const [from, until] = days;
  return days.length === 2 && !names.includes('/') && from! < until! ? Array.from({ length: until! - from! + 1 }, (_, index) => from! + index) : null;
}

/** The week `text` tells, on the clock of `zone`: none when any part of it can't be read. */
export function meestHours(text: string, zone: string | null, readAt: Date): PickupHours | null {
  const week: (DayHours | null)[] = Array<DayHours | null>(7).fill(null);
  for (const entry of text.trim().replace(/\.$/, '').split(',')) {
    const [, names, clocks] = ENTRY.exec(entry.trim()) ?? [];
    const days = names ? daysOf(names) : null;
    const range = RANGE.exec(clocks ?? '');
    const hours = clocks === CLOSED ? [] : range ? dayHours([[`${range[1]}:${range[2] ?? '00'}`, `${range[3]}:${range[4] ?? '00'}`]]) : null;
    if (!days || !hours || days.some(day => week[day])) return null;
    for (const day of days) week[day] = hours;
  }
  // Seven days closed are a branch without hours, not one that never opens.
  return week.some(day => day?.length) ? pickupHours({ time_zone: zone, read_at: readAt.toISOString(), week }) : null;
}
