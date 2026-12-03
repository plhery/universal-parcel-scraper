/**
 * Parceljet's tracker. The tracking page at parceljet.com/track posts `{ t: now, serviceBillNo: number }` to
 * `admin.parceljet.com/psj-cloud-web/api/method=com.psj.biz.track.get` and reads `code`: 0 with `data`, a record
 * or a list of them, each its number (`serviceBillNo`), its latest place, time and wording (`ctrackNewArea`,
 * `ctrackNewTime`, `ctrackNewComment`) and its rows (`details`), each a time (`ctrackTime`) and a wording
 * (`ctrackComment`). Any other code comes with a message the page shows instead: "订单不存在!" for a number it does
 * not hold.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { parceljetStage, statusMap } from './status.js';

export const PROVIDER = 'parceljet';
export const PARCELJET_MAX_BYTES = 512 * 1024;
const MAX_RECORDS = 5;
const MAX_ROWS = 300;
// The page sends the field trimmed; no public page shows a number, so any short code is taken.
const NUMBER = /^[A-Z0-9][A-Z0-9_-]{3,39}$/;
// "2026-03-12 14:20:00" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// The tracker's message for a number it does not hold.
const NOT_FOUND = /^订单不存在[!！]?$/u;

/** A Parceljet number as the adapter sends it: upper case, without spaces. */
export function normalizeParceljetNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.normalize('NFKC').toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Parceljet numbers are 4 to 40 letters and digits');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const own = (value: unknown) => (typeof value === 'string' ? value.normalize('NFKC').toUpperCase().replace(/\s+/gu, '') : '');

/** A row's time: an instant when it states an offset, else the wall clock the page prints. */
function clockOf(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  const parts = CLOCK.exec(text(value, 40));
  const date = parts ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  if (!parts || !date) return invalid('Parceljet returned an invalid time');
  const wall = `${date}T${parts[4]}:${parts[5]}:${parts[6] ?? '00'}`;
  if (!parts[7]) return { local_time: wall };
  const offset = parts[7] === 'Z' ? 'Z' : parts[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;

function eventOf(time: unknown, wording: unknown): CarrierEvent {
  const description = text(wording, 500);
  if (!description) return invalid('Parceljet returned a row without wording');
  const staged = parceljetStage(description);
  return { ...clockOf(time), description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
}

/** The record for one number, its rows newest first. */
export function parseParceljetReply(body: string, raw: string): CarrierResult {
  const number = normalizeParceljetNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch (error) {
    throw new SchemaError(PROVIDER, 'Parceljet returned a reply that is not JSON', { cause: error });
  }
  if (!isRecord(reply)) return invalid('Parceljet returned an invalid reply');
  if (reply.code !== 0) {
    if (NOT_FOUND.test(text(reply.message, 100))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'Parceljet could not look the number up');
  }
  // The page reads `data` alone; a compressed copy in its place is a reply it cannot show.
  if (reply.gzip === true) throw new IndeterminateError(PROVIDER, 'Parceljet returned a compressed reply');
  const records: unknown[] = Array.isArray(reply.data) ? reply.data as unknown[] : reply.data === null || reply.data === undefined ? [] : [reply.data];
  if (records.length > MAX_RECORDS) return invalid('Parceljet returned an invalid list of records');
  const record: unknown = records.find((item) => isRecord(item) && own(item.serviceBillNo) === number);
  if (record === undefined) throw new IndeterminateError(PROVIDER, 'Parceljet answered for another number');
  if (!isRecord(record)) return invalid('Parceljet returned an invalid record');

  const rows = record.details ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) return invalid('Parceljet returned an invalid list of rows');
  const events = (rows as unknown[]).map((row) => (isRecord(row) ? eventOf(row.ctrackTime, row.ctrackComment) : invalid('Parceljet returned an invalid row')));
  // The latest row heads the record with its place; without rows it is the record's only one.
  const head = text(record.ctrackNewComment, 500) ? eventOf(record.ctrackNewTime, record.ctrackNewComment) : null;
  if (head && !events.some((event) => sortKey(event) === sortKey(head) && event.description === head.description)) events.push(head);
  if (events.length === 0) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const area = text(record.ctrackNewArea, 200);
  if (head && area) {
    for (const event of events) if (sortKey(event) === sortKey(head) && event.description === head.description) event.location = area;
  }

  // Newest first; the reply's order breaks ties.
  const ordered = events.map((event, index) => ({ event, index }))
    .sort((a, b) => (sortKey(a.event) < sortKey(b.event) ? 1 : sortKey(a.event) > sortKey(b.event) ? -1 : a.index - b.index))
    .map(({ event }) => event);
  const latest = ordered[0]!;
  const lead = leadingScan(ordered, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events: ordered,
  };
}
