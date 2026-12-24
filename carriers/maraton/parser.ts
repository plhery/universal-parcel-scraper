/**
 * Maraton's tracker. Its older tracking form, `crmsys.maraton.poznan.pl/tracking`, takes the numbers in the
 * field `paczki` and answers a table with a row per number: the number (`Kod paczki`), the day and time the
 * parcel was sent and delivered (`Data i czas nadania`, `Data i czas doręczenia`), the recipient (`Odbiorca`)
 * and the status (`Status`). A number it does not know keeps its row, with the dates and recipient empty and
 * the status "Błędny kod", "wrong code".
 *
 * The times are Maraton's clocks in Poznań and carry no offset, so they stay wall clocks.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/text.js';

export const PROVIDER = 'Maraton';
// The reply for one number is under 3 kB.
export const MARATON_MAX_BYTES = 128 * 1024;
// Maraton publishes no layout: 4 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
const HEADER = ['Kod paczki', 'Data i czas nadania', 'Data i czas doręczenia', 'Odbiorca', 'Status'];
const NOT_FOUND = /^błędny kod$/iu;
// "2026-03-05 09:41:00", or "05.03.2026 09:41" and "05-03-2026 09:41", seconds and the time optional.
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const POLISH_CLOCK = /^(\d{2})[.-](\d{2})[.-](\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf/i;

/** The two milestones the table dates, in the order they happen. */
const MILESTONES: readonly { column: 1 | 2; description: string; stage: Stage }[] = [
  { column: 1, description: 'Nadanie', stage: 'accepted' },
  { column: 2, description: 'Doręczenie', stage: 'delivered' },
];

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const cellsOf = (row: string, tag: 'td' | 'th') =>
  [...row.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'gi'))].map((cell) => textFromHtml(cell[1], 300));

/** A Maraton number, upper case and without spaces. */
export function normalizeMaratonNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/** A cell's wall clock, its day alone when it has no time, or null when it is empty or the database's zero date. */
function clockOf(value: string): string | null {
  if (!value || /^0{4}-0{2}-0{2}\b|^0{2}[.-]0{2}[.-]0{4}\b/.test(value)) return null;
  const iso = ISO_CLOCK.exec(value);
  const polish = iso ? null : POLISH_CLOCK.exec(value);
  const parts = iso ? [iso[1], iso[2], iso[3], iso[4], iso[5], iso[6]] : polish ? [polish[3], polish[2], polish[1], polish[4], polish[5], polish[6]] : null;
  if (!parts) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
  const [year, month, date, hour, minute, second] = parts;
  const day = calendarDay(Number(year), Number(month), Number(date));
  if (!day || (hour !== undefined && (Number(hour) > 23 || Number(minute) > 59 || Number(second ?? 0) > 59))) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
  }
  return hour === undefined ? day : `${day}T${hour.padStart(2, '0')}:${minute}:${second ?? '00'}`;
}

/** The reply's row for one number: its milestones newest first, at their wall clocks, and its status. */
export function parseMaratonReply(body: string, raw: string): CarrierResult {
  const number = normalizeMaratonNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const table = /<table\b[^>]*>([\s\S]*?)<\/table>/i.exec(body)?.[1];
  if (!table) {
    // The form alone comes back when the tracker took no number.
    if (/<textarea\b[^>]*name="paczki"/i.test(body)) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without its table`);
  }
  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) => row[1]!);
  if (JSON.stringify(cellsOf(rows[0] ?? '', 'th')) !== JSON.stringify(HEADER)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an unknown table`);
  const cells = rows.slice(1).map((row) => cellsOf(row, 'td'));
  if (cells.some((row) => row.length !== HEADER.length)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
  const row = cells.find((candidate) => squeeze(candidate[0]!) === number);
  if (!row) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  const status = row[4]!;
  if (NOT_FOUND.test(status)) throw new NotFoundError(PROVIDER);

  const events: CarrierEvent[] = [];
  for (const { column, description, stage } of MILESTONES) {
    const local = clockOf(row[column]!);
    if (local) events.push({ local_time: local, description, stage, stage_source: 'carrier_map' });
  }
  // Newest first; at one clock, the delivery first.
  events.reverse().sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  if (!events.length && !status) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const worded = status ? classifyWording(status, 'in_transit') : null;
  const latest = events[0];
  const recipient = row[3]!;
  const stage = worded && worded.source !== 'none' ? worded.stage : latest?.stage as Stage | undefined;
  const source = worded && worded.source !== 'none' ? worded.source : 'carrier_map';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: status || latest!.description!,
    last_update: null,
    ...(latest ? { last_update_local: latest.local_time! } : {}),
    expected_delivery: null,
    ...(/\p{L}/u.test(recipient) ? { receiver_name: recipient } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
