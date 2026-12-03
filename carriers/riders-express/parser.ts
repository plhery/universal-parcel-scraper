/**
 * Riders Express's tracker. The tracking page at riders.com.pl asks `getOrderStatus.php?id=<number>` and
 * puts the HTML it answers into the page: seven labelled read-only fields, the parcel's status
 * (`status przesyłki`), whom it was delivered to, the days and times it was sent, picked up and delivered
 * (`data wysłania`, `data odbioru`, `data dostarczenia`), the order number and the parcel number.
 *
 * A number the courier's system holds nothing for comes back as the same fields left empty, with the
 * system's empty date, the first day of year 1, in each date. The page says nothing more to the visitor.
 *
 * The empty date reads `01-01-0001 12:00`: midnight on a 12-hour clock that prints no AM or PM. A time
 * of the reply could be either half of the day, so only its day is kept, as a wall-clock day.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/text.js';

export const PROVIDER = 'Riders Express';
// The reply is a fragment of under 2 kB.
export const RIDERS_MAX_BYTES = 64 * 1024;
// Riders publishes no layout: 4 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
// "05-03-2026 09:41": day, month, year and a 12-hour time without AM or PM.
const CLOCK = /^(\d{2})-(\d{2})-(\d{4})(?: (\d{1,2}):(\d{2}))?$/;
const FIELD = /<p\b[^>]*>([^<]*)<br\s*\/?>\s*<span\b[^>]*>\s*<input\b[^>]*\bvalue="([^"]*)"[^>]*>/gi;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf/i;

/** The page's field labels, by what they hold. */
const LABELS = {
  status: 'status przesyłki',
  deliveredTo: 'dostarczono do',
  pickedUp: 'data odbioru',
  delivered: 'data dostarczenia',
  order: 'numer zamówienia',
  sent: 'data wysłania',
  parcel: 'numer przesyłki',
} as const;

/** The milestones the reply dates, in the order they happen, with the words and stage each stands for. */
const MILESTONES: readonly { field: 'sent' | 'pickedUp' | 'delivered'; description: string; stage: Stage }[] = [
  { field: 'sent', description: 'Wysłanie', stage: 'registered' },
  { field: 'pickedUp', description: 'Odbiór', stage: 'accepted' },
  { field: 'delivered', description: 'Dostarczenie', stage: 'delivered' },
];

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A Riders Express number, upper case and without spaces, as the page sends what the visitor types. */
export function normalizeRidersNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/** A field's day, or null for an empty field or the system's empty date in year 1. */
function dayOf(value: string): string | null {
  if (!value) return null;
  const match = CLOCK.exec(value);
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
  const [, date, month, year, hour, minute] = match;
  if (Number(year) < 1000) return null;
  if (hour !== undefined && (Number(hour) > 23 || Number(minute) > 59)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  const day = calendarDay(Number(year), Number(month), Number(date));
  if (!day) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
  return day;
}

/** The reply's fields by label: every label the page prints, once. */
function fieldsOf(body: string): Record<keyof typeof LABELS, string> {
  const found = new Map<string, string>();
  for (const [, label, value] of body.matchAll(FIELD)) {
    const key = textFromHtml(label, 80).toLocaleLowerCase('pl-PL').replace(/\s*:$/u, '');
    if (found.has(key)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a field twice`);
    found.set(key, textFromHtml(value, 300));
  }
  const fields = {} as Record<keyof typeof LABELS, string>;
  for (const [field, label] of Object.entries(LABELS) as [keyof typeof LABELS, string][]) {
    const value = found.get(label);
    if (value === undefined) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without its ${label} field`);
    fields[field] = value;
  }
  return fields;
}

/**
 * The reply for one number: its milestones newest first, on their days, and its status. The fields left
 * empty with the system's empty dates are a number the courier holds nothing for.
 */
export function parseRidersReply(body: string, raw: string): CarrierResult {
  const number = normalizeRidersNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  // The script answers a request without a number with this word alone.
  if (body.trim() === 'ERROR') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const fields = fieldsOf(body);
  const days = Object.fromEntries(MILESTONES.map(({ field }) => [field, dayOf(fields[field])])) as Record<'sent' | 'pickedUp' | 'delivered', string | null>;
  const status = fields.status;
  const echoes = [fields.parcel, fields.order].filter(Boolean).map(squeeze);
  if (!status && !echoes.length && !fields.deliveredTo && Object.values(days).every((day) => day === null)) throw new NotFoundError(PROVIDER);
  // The reply belongs to the number when it gives it back as the parcel's or the order's.
  if (!echoes.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);

  const events: CarrierEvent[] = [];
  for (const { field, description, stage } of MILESTONES) {
    const day = days[field];
    if (day) events.push({ local_time: day, description, stage, stage_source: 'carrier_map' });
  }
  // Newest first; on one day, the later milestone first.
  events.reverse().sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  if (!events.length && !status) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const worded = status ? classifyWording(status, 'in_transit') : null;
  const latest = events[0];
  const stage = worded && worded.source !== 'none' ? worded.stage : latest?.stage as Stage | undefined;
  const source = worded && worded.source !== 'none' ? worded.source : 'carrier_map';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: status || latest!.description!,
    last_update: null,
    ...(latest ? { last_update_local: latest.local_time! } : {}),
    expected_delivery: null,
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
