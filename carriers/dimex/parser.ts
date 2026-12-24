/**
 * DIMEX's tracker. The tracking page at dimex.ws asks `tracking.dimex.ws/Tracking/{waybill}` with the
 * waybill again as `nomer`, which answers JSON: the waybill (`num`), the towns it goes from and to
 * (`from`, `to`) and either the route (`history`: `date`, `time`, `state`, `fio`) oldest first, or an
 * `error` the page shows instead. A waybill it does not hold gets "Информации по накладной не найдено."
 * ("no information on the waybill"); one it holds before its first scan gets its towns and
 * "Истории по накладной нет." ("the waybill has no history").
 *
 * A row's date is the day as `20.10.17`, its time `22:15`, in the office's local time, and the first row
 * gives no time. `fio` is the last row's note: the surname of whoever took the item, or why it was not
 * delivered. It is read as a name on a delivery alone.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { signerOrSpot } from '../../core/result/signer.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { dimexStage, statusMap } from './status.js';

export const PROVIDER = 'DIMEX';
// A reply is a few hundred bytes; a long route stays well under this.
export const DIMEX_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// DIMEX waybills are eight digits; its API documentation's example has letters. 5 to 20 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,20}$/;
const NOT_FOUND = /не\s+найден/i;
const NO_HISTORY = /истори[ия]\s.*\sнет\s*\.?$/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha|access denied/i;
// "20.10.17" or "20.10.2017", or "2017-10-20".
const DAY = /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})$|^(\d{4})-(\d{2})-(\d{2})$/;
// "22:15", "9:00" or "22:15:30".
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A DIMEX waybill, upper case and without spaces or hyphens, as the tracking page sends it. */
export function normalizeDimexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 5 to 20 letters and digits`);
  return number;
}

/** A row's wall clock: its day, with its time when it gives one; null when the day or the time is not a real one. */
function rowClock(date: string, time: string): string | null {
  const day = DAY.exec(date);
  if (!day) return null;
  const year = day[4] ? Number(day[4]) : day[3]!.length === 2 ? 2000 + Number(day[3]) : Number(day[3]);
  const calendar = day[4] ? calendarDay(year, Number(day[5]), Number(day[6])) : calendarDay(year, Number(day[2]), Number(day[1]));
  if (!calendar || year < 1998 || year > 2100) return null;
  if (!time) return calendar;
  const clock = TIME.exec(time);
  if (!clock || Number(clock[1]) > 23 || Number(clock[2]) > 59 || Number(clock[3] ?? 0) > 59) return null;
  return `${calendar}T${clock[1]!.padStart(2, '0')}:${clock[2]}:${clock[3] ?? '00'}`;
}

function readReply(body: string): Record<string, unknown> {
  if (!body.trim()) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered nothing`);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/u, ''));
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  return reply;
}

/** The route of one waybill, newest first, each row staged by DIMEX's wording. */
export function parseDimexReply(body: string, raw: string): CarrierResult {
  const number = normalizeDimexNumber(raw);
  const reply = readReply(body);
  if (typeof reply.num !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without the waybill`);
  if (reply.num.trim().toUpperCase() !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another waybill`);
  if (reply.error !== undefined && reply.error !== null && typeof reply.error !== 'string') {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid error`);
  }
  const error = text(reply.error, 300);
  if (error) {
    if (NOT_FOUND.test(error)) throw new NotFoundError(PROVIDER);
    if (NO_HISTORY.test(error)) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const rows = reply.history;
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid route`);

  const events: CarrierEvent[] = [];
  let note = '';
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.state, 300);
    if (!description) continue;
    const clock = rowClock(text(row.date, 20), text(row.time, 20));
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
    const staged = dimexStage(description);
    note = text(row.fio, 120);
    events.push({ local_time: clock, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // The tracker lists the route oldest first, the delivery last.
  const newestFirst = events.reverse();
  const latest = newestFirst[0]!;
  const lead = leadingScan(newestFirst, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const destination = text(reply.to, 120);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(/\p{L}{2}/u.test(destination) ? { receiver_address: destination } : {}),
    ...(latest.stage === 'delivered' ? signerOrSpot(note) : {}),
    events: newestFirst,
  };
}
