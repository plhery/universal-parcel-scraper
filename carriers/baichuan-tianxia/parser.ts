/**
 * The lookup behind BCTX's tracking page, `POST /index/tracking.html` on www.bctxtr.com, which answers
 * `{code, msg, data}`. A number it holds gets `code` 200 and `data.order_track`, one entry per order found, each with
 * its `order_number`, `waybill_number`, `user_order_number` and its rows in `logistics_list` (`time`, `text`). A
 * number it does not hold gets `code` 400 and `msg` 未查询到相关订单.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { BCTX_MAP } from './status.js';

export const PROVIDER = 'BCTX';
export const CARRIER = 'baichuan-tianxia';
// One order's reply is a few kilobytes.
export const BCTX_MAX_BYTES = 512 * 1024;
// The page asks for order, waybill or customer numbers; none has been seen, so any number of six to forty letters and
// digits with a digit is asked.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const CLOCK = /^(\d{4})[-/](\d{2})[-/](\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2}))?)?$/;
// The lookup's own answer for a number it does not hold.
const NO_ORDER = '未查询到相关订单';
const MAX_ENTRIES = 20;
const MAX_ROWS = 300;

/** A number BCTX's lookup can be asked for, upper case and without spaces or hyphens. */
export function normalizeBctxNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'BCTX numbers are six to forty letters and digits');
  return number;
}

function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new SchemaError(PROVIDER, `BCTX returned an invalid ${key}`);
  return clean(String(value), maxLength);
}

/** A row's wall clock, to the minute or the second as the row gives it, or its day alone. The lookup writes no zone. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const day = match ? `${match[1]}-${match[2]}-${match[3]}` : '';
  const time = match?.[4] ? `T${match[4]}${match[5] ? `:${match[5]}` : ''}` : '';
  const local = `${day}${time}`;
  const format = !match?.[4] ? 'yyyy-MM-dd' : match[5] ? "yyyy-MM-dd'T'HH:mm:ss" : "yyyy-MM-dd'T'HH:mm";
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat(format) !== local) throw new SchemaError(PROVIDER, 'BCTX returned an invalid row time');
  return local;
}

function stageOf(description: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source };
}

/**
 * The lookup's reply for one number. Only `code` 400 with the lookup's no-order wording is not found. The entry read
 * is the one order whose order, waybill or customer number is the whole number asked, as the page matches them;
 * anything else is indeterminate.
 */
export function parseBctx(payload: unknown, raw: string): CarrierResult {
  const number = normalizeBctxNumber(raw);
  if (!isRecord(payload) || (typeof payload.code !== 'number' && typeof payload.code !== 'string')) {
    throw new SchemaError(PROVIDER, 'BCTX returned an invalid reply');
  }
  if (String(payload.code) !== '200') {
    if (String(payload.code) === '400' && typeof payload.msg === 'string' && payload.msg.trim() === NO_ORDER) {
      throw new NotFoundError(PROVIDER, 'BCTX has no order under this number');
    }
    throw new IndeterminateError(PROVIDER, 'BCTX did not complete the order lookup');
  }
  const list = isRecord(payload.data) ? payload.data.order_track : undefined;
  if (!Array.isArray(list) || list.length > MAX_ENTRIES) throw new SchemaError(PROVIDER, 'BCTX returned invalid orders');
  const owns = (entry: Record<string, unknown>) => ['order_number', 'waybill_number', 'user_order_number']
    .some((key) => normalizeTrackingNumber(text(entry, key, 80)) === number);
  const entries = list.map((entry) => {
    if (!isRecord(entry)) throw new SchemaError(PROVIDER, 'BCTX returned an invalid order');
    return entry;
  }).filter(owns);
  if (entries.length !== 1) throw new IndeterminateError(PROVIDER, 'BCTX did not answer with the order asked');
  const rows = entries[0]!.logistics_list ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'BCTX returned invalid rows');
  const seen = new Set<string>();
  const events = rows.flatMap((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'BCTX returned an invalid row');
    const description = text(row, 'text', 500);
    if (!description) return [];
    const local = wallClock(text(row, 'time', 40));
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) return [];
    seen.add(key);
    const event: CarrierEvent = { local_time: local, description, ...stageOf(description) };
    return [{ event, index }];
  // Newest first; rows on the same clock keep the lookup's order.
  }).sort((left, right) => right.event.local_time!.localeCompare(left.event.local_time!) || left.index - right.index)
    .map(({ event }) => event);
  if (!events.length) throw new NoHistoryError(PROVIDER, 'BCTX lists the order without a history', { reason: 'listed' });
  const lead = leadingScan(events, BCTX_MAP);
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
