/**
 * When a pickup point is open, as its carrier states it for that very point.
 *
 * A weekday's hours say nothing about a public holiday, and some carriers write a coming closure into the weekday it
 * falls on. So the ordinary week counts for the seven days from `read_at` only, a day named by its date comes before
 * it, and a day nobody told anything about stays unknown rather than closed.
 */
import { isRecord, type JsonObject } from '../types.js';
import { calendarDay, explicitOffsetTime } from '../time/index.js';
import { countryCode, countryTimeZone } from '../time/zones.js';

/** A day's openings on the point's clock, in order: `[['09:00', '12:00'], ['14:00', '24:00']]`. None: closed all day. */
export type DayHours = [from: string, until: string][];

export interface PickupHours extends JsonObject {
  /** The point's IANA zone, on whose clock the hours are. */
  time_zone: string;
  /** When the carrier gave them. */
  read_at: string;
  /** Seven days from Monday on, null for one the carrier says nothing about. */
  week?: (DayHours | null)[];
  /** Days the carrier names by their date (`2027-01-01`), its holidays and closures among them. */
  days?: Record<string, DayHours>;
}

const CLOCK = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MINUTES_A_DAY = 24 * 60;
/** The days by date one point's hours may hold. */
const MAX_DAYS = 60;

function minutes(value: unknown): number | null {
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  const total = match ? Number(match[1]) * 60 + Number(match[2]) : -1;
  return match && Number(match[2]) < 60 && total <= MINUTES_A_DAY ? total : null;
}

const clock = (total: number): string => `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;

/**
 * A day's openings from the times a carrier writes ("09:00", "09:00:00"), in order; null when one can't be read, ends
 * before it begins or overlaps another. A minute short of midnight is midnight: 00:01 to 23:59 is the whole day.
 */
export function dayHours(ranges: readonly (readonly [from: unknown, until: unknown])[]): DayHours | null {
  const read: [number, number][] = [];
  for (const range of ranges) {
    const [from, until] = [minutes(range[0]), minutes(range[1])];
    // Midnight to midnight is how some write a day without hours, others a whole one.
    if (from === null || until === null || (from === 0 && until === 0)) return null;
    read.push([from === 1 ? 0 : from, until === MINUTES_A_DAY - 1 || until === 0 ? MINUTES_A_DAY : until]);
  }
  read.sort((left, right) => left[0] - right[0]);
  const openings: [number, number][] = [];
  for (const [from, until] of read) {
    const last = openings.at(-1);
    if (until <= from || (last && from < last[1])) return null;
    if (last && from === last[1]) last[1] = until;
    else openings.push([from, until]);
  }
  return openings.map(([from, until]) => [clock(from), clock(until)]);
}

function knownDay(value: unknown): DayHours | null {
  return Array.isArray(value) && value.every((range): range is [unknown, unknown] => Array.isArray(range) && range.length === 2) ? dayHours(value) : null;
}

function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false;
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone: value }));
  } catch {
    return false;
  }
}

/** The hours that can be read among those given, or null when they tell nothing about any day. */
export function pickupHours(value: unknown): PickupHours | null {
  if (!isRecord(value) || !isTimeZone(value.time_zone)) return null;
  const readAt = explicitOffsetTime(value.read_at);
  if (!readAt) return null;
  const week = Array.isArray(value.week) && value.week.length === 7 ? value.week.map(knownDay) : [];
  const days = Object.entries(isRecord(value.days) ? value.days : {}).slice(0, MAX_DAYS).flatMap(([day, hours]): [string, DayHours][] => {
    const [, year, month, date] = DAY.exec(day) ?? [];
    const known = calendarDay(Number(year), Number(month), Number(date)) === day ? knownDay(hours) : null;
    return known ? [[day, known]] : [];
  }).sort(([left], [right]) => left < right ? -1 : 1);
  const told = week.some(Boolean);
  if (!told && !days.length) return null;
  return { time_zone: value.time_zone, read_at: readAt.iso, ...(told ? { week } : {}), ...(days.length ? { days: Object.fromEntries(days) } : {}) };
}

/** The zone of a point by its country and postcode; null in a country with several clocks other than Spain and Portugal. */
export function pointTimeZone(country: unknown, postcode: unknown): string | null {
  const code = countryCode(country);
  const digits = typeof postcode === 'string' ? postcode.trim() : '';
  if (code === 'ES' && /^3[58]\d{3}$/.test(digits)) return 'Atlantic/Canary';
  if (code === 'PT' && /^9[0-4]/.test(digits)) return 'Atlantic/Madeira';
  if (code === 'PT' && /^9[5-9]/.test(digits)) return 'Atlantic/Azores';
  return countryTimeZone(country);
}
