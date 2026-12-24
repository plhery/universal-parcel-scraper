/**
 * Tapuz Delivery's tracker, the Baldar page crm.tapuzdelivery.co.il/Baldar/deliverystatus.aspx. The page posts
 * `{"deliveryNumber": <number>, "customerCode": -1}` to its page method `DeliveryStatus.aspx/GetStatus`, which answers
 * `{"d": <text>}`. An empty text is the page's "לא נמצאו פרטים" (no details found) and `ERROR` its error. Any other text
 * lists the deliveries that match the input, then `^~^` and a JSON object. Each delivery is an entry ended by `;` of
 * fields split by `|`: its number, a field the page does not show, a date and time, its status and the receiver's name.
 * The object's `LogData` rows (`DateAdded`, `TimeAdded`, `Comments`) are the delivery's history; the page does not draw
 * its `SmsMessages`. The lookup also matches the input against the orderer's name and phone, so only a delivery whose
 * number is the input is read. The text messages are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Tapuz Delivery';
export const TAPUZ_MAX_BYTES = 512 * 1024;
const MAX_DELIVERIES = 500;
const MAX_ROWS = 300;
// Baldar's delivery numbers are digits.
const NUMBER = /^\d{5,12}$/;
// The text that splits the deliveries from the history.
const PARTS = '^~^';
// "03/12/2026" or "3.12.26", or "2026-12-03" with a time of day the page's own time column replaces.
const DAY_FIRST = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?)?$/;
const YEAR_FIRST = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?)?$/;
// "14:05", "14:05:00" or "14:05:00.1234567".
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,7})?)?$/;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: number) => String(value).padStart(2, '0');

/** A Tapuz Delivery number, without spaces. */
export function normalizeTapuzNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 12 digits`);
  return number;
}

/** A history row's wall clock, from its date and time columns. The page writes no zone. */
function wallClock(date: unknown, time: unknown): string {
  const fail = () => new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const day = text(date, 40);
  const dayFirst = DAY_FIRST.exec(day);
  const yearFirst = dayFirst ? null : YEAR_FIRST.exec(day);
  const clock = TIME.exec(text(time, 20));
  if (!(dayFirst || yearFirst) || !clock) throw fail();
  const [year, month, dayOfMonth] = dayFirst
    ? [Number(dayFirst[3]!.length === 2 ? `20${dayFirst[3]}` : dayFirst[3]), Number(dayFirst[2]), Number(dayFirst[1])]
    : [Number(yearFirst![1]), Number(yearFirst![2]), Number(yearFirst![3])];
  const [hour, minute, second] = [Number(clock[1]), Number(clock[2]), Number(clock[3] ?? 0)];
  const at = new Date(Date.UTC(year, month - 1, dayOfMonth, hour, minute, second));
  if (at.getUTCMonth() !== month - 1 || at.getUTCDate() !== dayOfMonth || at.getUTCHours() !== hour || minute > 59 || second > 59) throw fail();
  return `${year}-${pad(month)}-${pad(dayOfMonth)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/** The history the page draws under the delivery: rows with a comment. */
function historyOf(log: string): unknown[] {
  if (!log.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(log);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a history that is not JSON`);
  }
  if (!isRecord(parsed)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const rows = parsed.LogData ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);
  return rows;
}

/** The page method's answer for one number: the delivery's history newest first, on its wall clocks. */
export function parseTapuzReply(body: string, raw: string): CarrierResult {
  const number = normalizeTapuzNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('d' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.d === '') throw new NotFoundError(PROVIDER, `${PROVIDER} has no delivery under this number`);
  if (reply.d === null || reply.d === 'ERROR' || reply.d === 'undefined') throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (typeof reply.d !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const [list = '', log = ''] = reply.d.split(PARTS);
  const deliveries = list.split(';').filter((entry) => entry.trim()).map((entry) => entry.split('|'));
  if (deliveries.length > MAX_DELIVERIES || deliveries.some((fields) => fields.length < 4)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid delivery list`);
  }
  // The input also matches names and phones: only a delivery under the number asked is this parcel.
  const delivery = deliveries.find((fields) => squeeze(text(fields[0], 64)) === number);
  if (!delivery) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for other deliveries`);
  // The history is the page's for the one delivery it lists; beside others, it may be theirs.
  const rows = deliveries.length === 1 ? historyOf(log) : [];

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.Comments, 500);
    if (!description) continue;
    const local = wallClock(row.DateAdded, row.TimeAdded);
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ index: kept.length, event: { local_time: local, description,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  // Newest first; rows of one minute keep the order the reply gives.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const status = text(delivery[3], 200);
  const receiver = text(delivery[4], 120);
  const worded = status ? classifyWording(status, 'in_transit') : null;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = worded && worded.source !== 'none' ? worded.stage : lead?.stage as Stage | undefined;
  const source = worded && worded.source !== 'none' ? worded.source : lead?.stage_source;
  const summary = {
    status: stage ? languageStageStatus(stage) : 'unknown' as const,
    ...(stage ? { current_stage: stage, current_stage_source: source ?? 'carrier_map' } : {}),
    last_status_text: status || events[0]?.description || null,
    expected_delivery: null,
    ...(/\p{L}/u.test(receiver) ? { receiver_name: receiver } : {}),
  };
  if (!events.length) {
    if (!status) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    // The page's status column, without a history to date it.
    return { ...summary, last_update: null, summary_only: true, events: [] };
  }
  return { ...summary, last_update: null, last_update_local: events[0]!.local_time!, events };
}
