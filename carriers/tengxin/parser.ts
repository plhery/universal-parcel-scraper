/**
 * The reply of `getOrderTrackDetailList` on interface.txfba.com, which TENGXIN's tracking page posts its numbers to.
 * It answers `{code: 200, message, data, total}`, whose `data` holds one entry per order found, `{billNo, trackList}`;
 * each row of `trackList` repeats the order's numbers and `status` beside its own step: `trackName`, `trackInfo`
 * (Chinese), `trackInfoEn`, `trackPosition` and `trackTime`. A number it does not hold gets an empty `data`.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isTengxinNotice, statusMap } from './status.js';

export const PROVIDER = 'TENGXIN';
export const CARRIER = 'tengxin';
// One order's reply is a few tens of kilobytes; the lookup can answer a few orders at once.
export const TENGXIN_MAX_BYTES = 1024 * 1024;
// The page asks for waybill numbers. Taken here as one number of six to forty letters and digits with a digit, so a
// short or bare word, which the lookup can match against other fields of other customers' orders, is never asked.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/;
const MAX_ORDERS = 50;
const MAX_ROWS = 300;

/** A number TENGXIN's tracker can be asked for, upper case and without spaces or hyphens. */
export function normalizeTengxinNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'TENGXIN numbers are six to forty letters and digits');
  return number;
}

function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `TENGXIN returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** A row's wall clock to the second. The tracker writes no zone. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const local = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'TENGXIN returned an invalid row time');
  }
  return local;
}

const same = (value: string, number: string) => Boolean(value) && normalizeTrackingNumber(value) === number;

function rowsOf(order: Record<string, unknown>): Record<string, unknown>[] {
  const rows = order.trackList ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'TENGXIN returned invalid rows');
  return rows.map((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'TENGXIN returned an invalid row');
    return row;
  });
}

/** Whether an order is the number asked: its waybill number, or the transfer number its rows carry. */
function names(order: Record<string, unknown>, rows: Record<string, unknown>[], number: string): boolean {
  return same(text(order, 'billNo', 80), number) || rows.some((row) => same(text(row, 'billTrackNo', 80), number));
}

function stageOf(name: string, ...wordings: string[]): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const mapped = name ? statusMap.stage(name, name) : undefined;
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  if (isTengxinNotice(name)) return {};
  for (const wording of wordings) {
    const worded = wording ? classifyWording(wording, 'in_transit') : null;
    if (worded && worded.source !== 'none') return { stage: worded.stage, stage_source: worded.source };
  }
  return {};
}

/**
 * The reply for one number. An empty `data` is the only not-found. The lookup also matches other fields of other
 * customers' orders, so an order is read only when its `billNo`, or the `billTrackNo` its rows carry, is the whole
 * number asked; a reply holding only other orders is indeterminate. Rows keep their wall clocks, newest first, in
 * English when the row has it, as the page shows them first. The newest row the map or the shared wording rules
 * stage sets the parcel's stage, else the order's `status` does.
 */
export function parseTengxin(payload: unknown, raw: string): CarrierResult {
  const number = normalizeTengxinNumber(raw);
  if (!isRecord(payload) || (typeof payload.code !== 'number' && typeof payload.code !== 'string')) {
    throw new SchemaError(PROVIDER, 'TENGXIN returned an invalid reply');
  }
  if (String(payload.code) !== '200') throw new IndeterminateError(PROVIDER, 'TENGXIN did not complete the lookup');
  const orders = payload.data;
  if (!Array.isArray(orders) || orders.length > MAX_ORDERS) throw new SchemaError(PROVIDER, 'TENGXIN returned invalid orders');
  if (!orders.length) throw new NotFoundError(PROVIDER, 'TENGXIN has no order under this number');
  const matched = orders.flatMap((order) => {
    if (!isRecord(order)) throw new SchemaError(PROVIDER, 'TENGXIN returned an invalid order');
    const rows = rowsOf(order);
    return names(order, rows, number) ? [rows] : [];
  });
  if (!matched.length) throw new IndeterminateError(PROVIDER, 'TENGXIN answered with orders that are not the number asked');
  if (matched.length > 1) throw new IndeterminateError(PROVIDER, 'TENGXIN answered with more than one order for the number');
  const rows = matched[0]!;

  const seen = new Set<string>();
  const found = rows.flatMap((row, index) => {
    const chinese = text(row, 'trackInfo');
    const english = text(row, 'trackInfoEn');
    const description = english || chinese;
    if (!description) return [];
    const local = wallClock(text(row, 'trackTime', 40));
    const location = text(row, 'trackPosition', 160);
    const name = text(row, 'trackName', 80);
    const key = JSON.stringify([local, name, description, location]);
    if (seen.has(key)) return [];
    seen.add(key);
    const event: CarrierEvent = {
      local_time: local, description,
      ...(location ? { location } : {}),
      ...(name ? { provider_code: name } : {}),
      ...stageOf(name, chinese, english),
    };
    return [{ event, index }];
  });
  // Newest first; rows on the same clock keep the tracker's order.
  const events = found.sort((left, right) => right.event.local_time!.localeCompare(left.event.local_time!) || left.index - right.index)
    .map(({ event }) => event);
  if (!events.length) throw new NoHistoryError(PROVIDER, 'TENGXIN lists the order without a history', { reason: 'listed' });

  const lead = leadingScan(events, statusMap);
  const status = rows.map((row) => text(row, 'status', 80)).find(Boolean) ?? '';
  const summary = lead ? undefined : stageOf(status, status);
  const stage = (lead?.stage ?? summary?.stage) as Stage | undefined;
  const latest = events[0]!;
  // Every row repeats both; the page reads them off the first.
  const [waybill, transfer] = [text(rows[0]!, 'billNo', 80), text(rows[0]!, 'billTrackNo', 80)];
  const country = countryCode(rows[0]!.recipientCountry);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: (lead ?? summary)!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...(/^[A-Z\d-]{6,40}$/i.test(transfer) && transfer !== waybill ? { delivery_tracking_number: transfer } : {}),
    events,
  };
}
