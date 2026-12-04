/**
 * The lookup behind the order tracking box on AAF's site, `v1/track/aafOrderTrack/getTrackInfo` on www.szaaf.com,
 * which answers `{success, code, message, data}`. A number it holds gets `code` 200 and its rows in `data`, each
 * `{orderNo, content, eventTime, eventTimeType, location}`, newest first; a number it does not hold gets `code` 500
 * and 系统无此订单号对应的订单信息 ("the system has no order under this number").
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { statusMap } from './status.js';

export const PROVIDER = 'AAF';
export const CARRIER = 'aaf';
// One order's reply is a few kilobytes.
export const AAF_MAX_BYTES = 512 * 1024;
// System order numbers read AAGM and ten digits in AAF's published examples; the box takes any order number, so
// any number of six to forty letters and digits with a digit is asked.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/;
const MAX_ROWS = 300;
const NOT_FOUND = /^系统无此订单号对应的订单信息/;
// A place the tracker writes for any place in China, which names none.
const NO_PLACE = new Set(['国内地点']);

/** A number AAF's lookup can be asked for, upper case and without spaces or hyphens. */
export function normalizeAafNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'AAF numbers are six to forty letters and digits');
  return number;
}

function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new SchemaError(PROVIDER, `AAF returned an invalid ${key}`);
  return clean(String(value), maxLength);
}

/** A row's wall clock to the second. The lookup writes no zone. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const local = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'AAF returned an invalid row time');
  }
  return local;
}

function stageOf(description: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const mapped = statusMap.stage(null, description);
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source };
}

/**
 * The lookup's reply for one number. Its no-such-order answer is the only not-found; the rows read are those whose
 * `orderNo` is the whole number asked, and a reply holding only another order's rows is indeterminate.
 */
export function parseAaf(payload: unknown, raw: string): CarrierResult {
  const number = normalizeAafNumber(raw);
  if (!isRecord(payload) || (typeof payload.code !== 'number' && typeof payload.code !== 'string')) {
    throw new SchemaError(PROVIDER, 'AAF returned an invalid reply');
  }
  const code = String(payload.code);
  const message = typeof payload.message === 'string' ? payload.message.trim() : '';
  if (code === '500' && NOT_FOUND.test(message)) throw new NotFoundError(PROVIDER, 'AAF has no order under this number');
  if (code !== '200') throw new IndeterminateError(PROVIDER, 'AAF did not complete the order lookup');
  if (!Array.isArray(payload.data) || payload.data.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'AAF returned invalid rows');
  const rows = payload.data.map((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'AAF returned an invalid row');
    return row;
  });
  const own = rows.filter((row) => normalizeTrackingNumber(text(row, 'orderNo', 80)) === number);
  // Asked by a customer's own reference, the lookup answers with the system order's rows: that is not the number asked.
  if (own.length !== rows.length) throw new IndeterminateError(PROVIDER, 'AAF did not answer with the order asked');
  const seen = new Set<string>();
  const events = own.flatMap((row, index) => {
    // A row of type 2 is a step the tracker expects, not one that happened.
    if (text(row, 'eventTimeType', 4) === '2') return [];
    const description = text(row, 'content', 500);
    if (!description) return [];
    const local = wallClock(text(row, 'eventTime', 40));
    const place = text(row, 'location', 120);
    const location = place && !NO_PLACE.has(place) ? place : '';
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) return [];
    seen.add(key);
    const event: CarrierEvent = { local_time: local, description, ...(location ? { location } : {}), ...stageOf(description) };
    return [{ event, index }];
  }).sort((left, right) => right.event.local_time!.localeCompare(left.event.local_time!) || left.index - right.index)
    .map(({ event }) => event);
  if (!events.length) throw new NoHistoryError(PROVIDER, 'AAF lists the order without a history', { reason: 'listed' });
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const latest = events[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
