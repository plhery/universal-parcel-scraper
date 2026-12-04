/**
 * The lookup behind Aknien's logistics tracking page, `selectSysOrderTrajectoryTrackApiList` under
 * `logisitics-news` on www.aknien.cn, which answers `{code, msg, data}`. `data` holds an entry per order found,
 * whose `sysOrderTrajectoryTrackList` rows are `{orderNo, clientTrajectoryDate, clientTrajectory}`; a number it
 * does not hold gets `code` 200 and an empty `data`.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { AKNIEN_MAP } from './status.js';

export const PROVIDER = 'Aknien';
export const CARRIER = 'aknien';
// One order's reply is a few kilobytes.
export const AKNIEN_MAX_BYTES = 512 * 1024;
// The page asks for order numbers; none has been seen, so any number of six to forty letters and digits with a digit is asked.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2}))?)?$/;
const MAX_ENTRIES = 20;
const MAX_ROWS = 300;

/** A number Aknien's lookup can be asked for, upper case and without spaces or hyphens. */
export function normalizeAknienNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Aknien numbers are six to forty letters and digits');
  return number;
}

function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new SchemaError(PROVIDER, `Aknien returned an invalid ${key}`);
  return clean(String(value), maxLength);
}

/** A row's wall clock, to the minute or the second as the row gives it, or its day alone. The lookup writes no zone. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const time = match?.[2] ? `T${match[2]}${match[3] ? `:${match[3]}` : ''}` : '';
  const local = match ? `${match[1]}${time}` : '';
  const format = !match?.[2] ? 'yyyy-MM-dd' : match[3] ? "yyyy-MM-dd'T'HH:mm:ss" : "yyyy-MM-dd'T'HH:mm";
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat(format) !== local) throw new SchemaError(PROVIDER, 'Aknien returned an invalid row time');
  return local;
}

function stageOf(description: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source };
}

/**
 * The lookup's reply for one number. An empty `data` is the only not-found. The entry read is the one order whose
 * rows, and its own `orderNo` when it states one, are all of the whole number asked; anything else is indeterminate.
 */
export function parseAknien(payload: unknown, raw: string): CarrierResult {
  const number = normalizeAknienNumber(raw);
  if (!isRecord(payload) || (typeof payload.code !== 'number' && typeof payload.code !== 'string')) {
    throw new SchemaError(PROVIDER, 'Aknien returned an invalid reply');
  }
  if (String(payload.code) !== '200' || payload.success === false) throw new IndeterminateError(PROVIDER, 'Aknien did not complete the order lookup');
  if (!Array.isArray(payload.data) || payload.data.length > MAX_ENTRIES) throw new SchemaError(PROVIDER, 'Aknien returned invalid orders');
  if (!payload.data.length) throw new NotFoundError(PROVIDER, 'Aknien has no order under this number');
  const entries = payload.data.map((entry) => {
    if (!isRecord(entry)) throw new SchemaError(PROVIDER, 'Aknien returned an invalid order');
    const rows = entry.sysOrderTrajectoryTrackList ?? [];
    if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Aknien returned invalid rows');
    return { entry, rows: rows.map((row) => {
      if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Aknien returned an invalid row');
      return row;
    }) };
  });
  const own = ({ entry, rows }: (typeof entries)[number]) => {
    const stated = text(entry, 'orderNo', 80);
    return (!stated || normalizeTrackingNumber(stated) === number)
      && rows.every((row) => normalizeTrackingNumber(text(row, 'orderNo', 80)) === number);
  };
  if (entries.length !== 1 || !own(entries[0]!)) throw new IndeterminateError(PROVIDER, 'Aknien did not answer with the order asked');
  const seen = new Set<string>();
  const events = entries[0]!.rows.flatMap((row, index) => {
    const description = text(row, 'clientTrajectory', 500);
    if (!description) return [];
    const local = wallClock(text(row, 'clientTrajectoryDate', 40));
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) return [];
    seen.add(key);
    const event: CarrierEvent = { local_time: local, description, ...stageOf(description) };
    return [{ event, index }];
  // Newest first; rows on the same clock keep the lookup's order.
  }).sort((left, right) => right.event.local_time!.localeCompare(left.event.local_time!) || left.index - right.index)
    .map(({ event }) => event);
  if (!events.length) throw new NoHistoryError(PROVIDER, 'Aknien lists the order without a history', { reason: 'listed' });
  const lead = leadingScan(events, AKNIEN_MAP);
  const stage = lead?.stage as Stage | undefined;
  const latest = events[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source! } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
