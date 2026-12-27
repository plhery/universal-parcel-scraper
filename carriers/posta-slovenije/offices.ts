import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/** The post office finder of posta.si, asked for one office by its number, without a key. */
export const POSTA_SLOVENIJE_OFFICES = 'https://www.posta.si/zasebno-site/_vti_bin/PostaSI/PostOffices/PostOfficesService.svc/PostalOffice/';
/** An office comes with its neighbours' lockers, and a city's main one with the whole city. */
export const POSTA_SLOVENIJE_OFFICES_MAX_BYTES = 2_000_000;
const ZONE = 'Europe/Ljubljana';
/** The days from Monday on, as the finder numbers them. */
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];
/** A round of stops with a van, whose hours are those of its stops. */
const MOBILE = 'PR';
const MONTHS = ['januarja', 'februarja', 'marca', 'aprila', 'maja', 'junija', 'julija', 'avgusta', 'septembra', 'oktobra', 'novembra', 'decembra'];
// "Dne, 24. in 31. decembra 2026 bo pošta poslovala po skrajšanem delovnem času, in sicer od 8:00 do 13:00."
const SHORTER = /^Dne,? (\d{1,2}\.(?:(?:,| in) \d{1,2}\.)*) (\p{L}+) (\d{4}) bo pošta poslovala po skrajšanem delovnem času, in sicer od (\d{1,2}[.:]\d{2}) do (\d{1,2}[.:]\d{2})\.?$/iu;
// What an office on duty in the evening doesn't do then. Those hours stand under a number of their own.
const ON_DUTY = /^Na dežurni pošti ni mogoče prevzemati pošiljk(?:, denarne storitve pa je možno opravljati samo ob sobotah)?\.?$/i;

/** The openings of a day, none when it is closed, null when they can't be read. */
function openings(day: Record<string, unknown>): DayHours | null {
  const ranges = [[day.WorkingTimeFrom, day.WorkingTimeTo], [day.OtherTimeFrom, day.OtherTimeTo]] as const;
  return dayHours(ranges.filter(range => range.some(time => time !== null && time !== undefined && time !== '')));
}

/** The days a remark names with their hours, none for one that changes nothing, null for one that isn't understood. */
function remarkDays(remark: unknown): Record<string, DayHours> | null {
  if (remark === null || remark === undefined) return {};
  if (typeof remark !== 'string') return null;
  const text = clean(remark, 500);
  if (!text || ON_DUTY.test(text)) return {};
  const [, dates = '', month = '', year, from = '', until = ''] = SHORTER.exec(text) ?? [];
  const hours = dayHours([[from.replace('.', ':'), until.replace('.', ':')]]);
  const days = (dates.match(/\d+/g) ?? []).map(date => calendarDay(Number(year), MONTHS.indexOf(month.toLowerCase()) + 1, Number(date)));
  return hours && days.length && days.every(day => day !== null) ? Object.fromEntries(days.map(day => [day, hours])) : null;
}

/** When the post office of this number is open, or null when the finder doesn't tell it whole. */
export function officeHours(reply: unknown, office: string, readAt = new Date()): PickupHours | null {
  const named = (Array.isArray(reply) ? reply : []).filter(isRecord).filter(row => row.PostalId === office);
  const [row] = named;
  if (!row || named.length > 1 || row.Active !== 1 || row.PostalClass === MOBILE || !Array.isArray(row.FormatWorkingDays)) return null;
  const listed = row.FormatWorkingDays.filter(isRecord);
  const week = WEEKDAYS.map(number => {
    const days = listed.filter(day => day.Day === number);
    return days.length === 1 ? openings(days[0]!) : null;
  });
  const [first, second] = [remarkDays(row.Remark1), remarkDays(row.Remark2)];
  // A week without an opening is an office that is shut or hasn't given its hours.
  if (!first || !second || week.includes(null) || !week.some(day => day?.length)) return null;
  return pickupHours({ time_zone: ZONE, read_at: readAt.toISOString(), week, days: { ...first, ...second } });
}
