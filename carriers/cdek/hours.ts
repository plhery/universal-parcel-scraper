import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { calendarDay } from '../../core/time/index.js';
import { countryTimeZone } from '../../core/time/zones.js';
import { isRecord, type JsonObject } from '../../core/types.js';

const DAY_MS = 86_400_000;
/** How many days of one closure, or of one run of shorter days, are kept. */
const MAX_DAYS = 31;

const listed = (value: unknown): JsonObject[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every(isRecord)) throw new TypeError('not a list of days');
  return value;
};

const dayStart = (value: unknown): number => {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value)) ?? [];
  if (!calendarDay(Number(year), Number(month), Number(day))) throw new TypeError('not a day');
  return Date.parse(`${String(value)}T00:00:00Z`);
};

/** The office's holidays and its shorter days, each from its first day to its last, those over before it was read left out. */
function datedDays(office: JsonObject, readAt: Date): Record<string, DayHours> {
  // The day before is still today west of UTC.
  const first = (Math.floor(readAt.getTime() / DAY_MS) - 1) * DAY_MS;
  const days: Record<string, DayHours> = {};
  const add = (span: JsonObject, hours: DayHours | null) => {
    const [from, until] = [dayStart(span.dateBegin), dayStart(span.dateEnd)];
    if (!hours || until < from) throw new TypeError('not a day’s hours');
    for (let day = Math.max(from, first), count = 0; day <= until && count < MAX_DAYS; day += DAY_MS, count += 1) {
      const date = new Date(day).toISOString().slice(0, 10);
      // Told twice, a day's hours aren't settled.
      if (days[date]) throw new TypeError('a day told twice');
      days[date] = hours;
    }
  };
  for (const span of listed(office.holidays)) add(span, []);
  for (const span of listed(office.shorterDays)) add(span, dayHours([[span.timeBegin, span.timeEnd]]));
  return days;
}

/**
 * When a CDEK office is open: its ordinary week, its holidays and its shorter days, on the clock of its city. A week or
 * a named day that can't be read leaves the hours out altogether, and never costs the office its address.
 */
export function cdekOfficeHours(office: JsonObject, cityZone: string | undefined, readAt: Date): PickupHours | null {
  try {
    const times = listed(office.worktimes);
    if (!times.length || times.some(({ day }) => !Number.isInteger(day) || Number(day) < 1 || Number(day) > 7)) return null;
    const week = Array.from({ length: 7 }, (_, index) => {
      const spans = times.filter(({ day }) => day === index + 1);
      if (!spans.length) return index === 6 && office.isWorkingSunday === false ? [] : null;
      const hours = dayHours(spans.map(({ startTime, stopTime }) => [startTime, stopTime]));
      if (!hours) throw new TypeError('not a day’s hours');
      return hours;
    });
    return pickupHours({ time_zone: cityZone ?? countryTimeZone(office.countryIsoCode), read_at: readAt.toISOString(), week, days: datedDays(office, readAt) });
  } catch {
    return null;
  }
}
