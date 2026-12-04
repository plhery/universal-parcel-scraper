/**
 * Mr. Courier's tracker. The tracking page at mrcourier.al posts the code to its back office's web service,
 * `backoffice.mrcourier.al/webservice.php?operation=GetTracking`, as JSON in the form field `element`. The
 * service answers `success` and either the history (`result.Details`: `date`, `message`), or an error whose
 * `message` the page shows instead. A code it does not hold gets "Dergesa nuk u gjet" ("the shipment was not
 * found"). The reply does not repeat the code.
 *
 * The page writes each row's date and message as they come, in the order they come; no reply with a history is
 * known, so a date is read as a day with an optional time, written year first or day first.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Mr. Courier';
// A reply is a few hundred bytes; a long history stays well under this.
export const MR_COURIER_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// Its page's only example is MR and six digits; no layout is published. 5 to 30 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,30}$/;
const NOT_FOUND = /\bnuk\s+u\s+gjet\b/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha|access denied/i;
// "2026-03-05 09:12:00" or "2026-03-05".
const YEAR_FIRST = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
// "05.03.2026 09:12", "05/03/2026" or "05-03-2026 09:12:00".
const DAY_FIRST = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}),?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
// No wording of Mr. Courier's is known: the shared rules stage its rows.
const NO_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** A Mr. Courier code, upper case and without spaces or hyphens. */
export function normalizeMrCourierNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} codes are 5 to 30 letters and digits`);
  return number;
}

/** A row's wall clock: its day, with its time when it gives one; null when the day or the time is not a real one. */
function rowClock(text: string): string | null {
  const iso = YEAR_FIRST.exec(text);
  const local = iso ? null : DAY_FIRST.exec(text);
  if (!iso && !local) return null;
  const [year, month, date, hour, minute, second] = iso
    ? [iso[1], iso[2], iso[3], iso[4], iso[5], iso[6]]
    : [local![3], local![2], local![1], local![4], local![5], local![6]];
  const day = Number(year) >= 2000 && Number(year) <= 2100 ? calendarDay(Number(year), Number(month), Number(date)) : null;
  if (!day || hour === undefined) return day;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second ?? 0) > 59) return null;
  return `${day}T${hour.padStart(2, '0')}:${minute}:${second ?? '00'}`;
}

function readReply(body: string): Record<string, unknown> {
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/u, ''));
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.success !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  return reply;
}

/** The history of one code, newest first, each row staged by the shared wording rules. */
export function parseMrCourierReply(body: string, raw: string): CarrierResult {
  normalizeMrCourierNumber(raw);
  const reply = readReply(body);
  if (!reply.success) {
    const message = isRecord(reply.error) ? clean(reply.error.message, 300) : '';
    if (NOT_FOUND.test(message)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const rows = isRecord(reply.result) ? reply.result.Details : undefined;
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);

  const events: CarrierEvent[] = [];
  for (const row of rows) {
    if (!isRecord(row) || (typeof row.message !== 'string' && row.message != null) || typeof row.date !== 'string') {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    }
    // The page writes the message as markup.
    const description = textFromHtml(row.message, 300);
    if (!description) continue;
    const local_time = rowClock(clean(row.date, 40));
    if (!local_time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time, description, ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // The rows come in the service's order: turn an oldest-first list around, then keep the newest first.
  if (events[0]!.local_time! < events.at(-1)!.local_time!) events.reverse();
  const newestFirst = events.map((event, index) => ({ event, index }))
    .sort((a, b) => (a.event.local_time! < b.event.local_time! ? 1 : a.event.local_time! > b.event.local_time! ? -1 : a.index - b.index))
    .map(({ event }) => event);
  const latest = newestFirst[0]!;
  const lead = leadingScan(newestFirst, NO_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording:language' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events: newestFirst,
  };
}
