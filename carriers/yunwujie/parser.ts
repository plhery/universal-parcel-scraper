/**
 * The two lookups behind YUNWUJIE's cargo tracking page, both on customerapi.yunwuj.com and both answering
 * `{code, message, data}`, `code` 10000 when the lookup ran:
 * - `tracking/getTrackInfo`, the freight tab asked by order number, answers `data` as one entry per number,
 *   `{orderNumber, track, url}`, whose rows are `{content, trackTime}`; a number it does not hold gets `code` 40000
 *   and 单号不存在 ("no such number").
 * - `sps/order/queryTracksByOrderId`, the small-parcel tab, answers `data` as the rows themselves, `{content,
 *   trackTime}`, and an empty `data` for a number it does not hold.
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

export const PROVIDER = 'YUNWUJIE';
export const CARRIER = 'yunwujie';
// One order's reply is a few kilobytes.
export const YUNWUJIE_MAX_BYTES = 512 * 1024;
// The page asks for order or tracking numbers. Taken here as one number of six to forty letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/;
// The label a row can open with, such as [已签收], which the page reads to show the proof of delivery.
const LABEL = /^\s*[[【]([^\]】]{1,20})[\]】]\s*/;
const MAX_ROWS = 300;
const OK = '10000';
const NOT_FOUND = { code: '40000', message: '单号不存在' };

/** A number YUNWUJIE's lookups can be asked for, upper case and without spaces or hyphens. */
export function normalizeYunwujieNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'YUNWUJIE numbers are six to forty letters and digits');
  return number;
}

function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `YUNWUJIE returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** A row's wall clock to the second. The lookups write no zone. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const local = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'YUNWUJIE returned an invalid row time');
  }
  return local;
}

function reply(payload: unknown): { code: string; message: string; data: unknown } {
  if (!isRecord(payload) || (typeof payload.code !== 'number' && typeof payload.code !== 'string')) {
    throw new SchemaError(PROVIDER, 'YUNWUJIE returned an invalid reply');
  }
  return { code: String(payload.code), message: typeof payload.message === 'string' ? clean(payload.message, 120) : '', data: payload.data };
}

function stageOf(label: string, content: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const mapped = label ? statusMap.stage(label, label) : undefined;
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  const worded = classifyWording(content, 'in_transit');
  return worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source };
}

/** Rows newest first on their wall clocks, staged by their label or the shared wording rules, as one result. */
function result(rows: unknown): CarrierResult {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'YUNWUJIE returned invalid rows');
  const seen = new Set<string>();
  const found = rows.flatMap((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'YUNWUJIE returned an invalid row');
    const description = text(row, 'content', 500);
    if (!description) return [];
    const local = wallClock(text(row, 'trackTime', 40));
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) return [];
    seen.add(key);
    const label = LABEL.exec(description)?.[1]?.trim() ?? '';
    const event: CarrierEvent = { local_time: local, description, ...(label ? { provider_code: label } : {}), ...stageOf(label, description) };
    return [{ event, index }];
  });
  // Newest first, as the page sorts them; rows on the same clock keep the lookup's order.
  const events = found.sort((left, right) => right.event.local_time!.localeCompare(left.event.local_time!) || left.index - right.index)
    .map(({ event }) => event);
  if (!events.length) throw new NoHistoryError(PROVIDER, 'YUNWUJIE lists the shipment without a history', { reason: 'listed' });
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

/**
 * The freight lookup's reply for one order number. Its no-such-number answer is the only not-found; the entry read is
 * the one whose `orderNumber` is the whole number asked.
 */
export function parseYunwujieOrder(payload: unknown, raw: string): CarrierResult {
  const number = normalizeYunwujieNumber(raw);
  const { code, message, data } = reply(payload);
  if (code === NOT_FOUND.code && message === NOT_FOUND.message) throw new NotFoundError(PROVIDER, 'YUNWUJIE has no order under this number');
  if (code !== OK) throw new IndeterminateError(PROVIDER, 'YUNWUJIE did not complete the order lookup');
  if (!Array.isArray(data)) throw new SchemaError(PROVIDER, 'YUNWUJIE returned invalid orders');
  const orders = data.map((order) => {
    if (!isRecord(order)) throw new SchemaError(PROVIDER, 'YUNWUJIE returned an invalid order');
    return order;
  }).filter((order) => normalizeTrackingNumber(text(order, 'orderNumber', 80)) === number);
  if (orders.length !== 1) throw new IndeterminateError(PROVIDER, 'YUNWUJIE did not answer with the order asked');
  return result(orders[0]!.track ?? []);
}

/** The small-parcel lookup's reply for one tracking number. An empty `data` is the only not-found. */
export function parseYunwujieParcel(payload: unknown, raw: string): CarrierResult {
  normalizeYunwujieNumber(raw);
  const { code, data } = reply(payload);
  if (code !== OK) throw new IndeterminateError(PROVIDER, 'YUNWUJIE did not complete the parcel lookup');
  if (!Array.isArray(data)) throw new SchemaError(PROVIDER, 'YUNWUJIE returned invalid parcel rows');
  if (!data.length) throw new NotFoundError(PROVIDER, 'YUNWUJIE has no parcel under this number');
  return result(data);
}
