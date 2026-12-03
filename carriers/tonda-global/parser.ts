/**
 * Tonda Global's tracking page, `www.tarrive.com/track`, posts `{hawbCodeList, token}` to
 * `api.tarrive.com/track/Track/QueryTrack`. The reply is `{status, success, msg, data}`: `data` lists one
 * order per number it holds, `{shipperHawbCode, consigneeCountryCode, items}` or the same with `trackList`,
 * whose rows are `{trackTime, trackContent}` or `{trackTime, trackDesc}`. An empty list is a number it does
 * not hold.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, tondaStage } from './status.js';

export const CARRIER = 'tonda-global';
export const PROVIDER = 'Tonda Global';
// An order's reply is a few kilobytes.
export const TONDA_MAX_BYTES = 512 * 1024;
const MAX_ORDERS = 20;
const MAX_ROWS = 300;
// The page keeps letters and digits of what is typed. Taken here as one number of 5 to 40 with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a "T", seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T]([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\.\d{1,7})?$/;

const text = (value: unknown, max: number) => clean(value, max);
const pad = (value: string) => value.padStart(2, '0');
const compact = (value: unknown) => (typeof value === 'string' ? value.toUpperCase().replace(/[^A-Z0-9]/g, '') : '');

/** A Tonda Global number, as the page sends it: letters and digits, upper case. */
export function normalizeTondaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).replace(/[^A-Z0-9]/g, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters and digits`);
  return number;
}

/** A row's wall clock. The reply writes no zone, and the lines run through three countries. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  const date = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  if (!match || !date) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  return `${date}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}`;
}

/** The rows of an order, from `items` or `trackList`, as the page reads either. */
function rowsOf(order: Record<string, unknown>): { time: unknown; description: string }[] {
  // The page reads `items` when it is a list; the adapter refuses one that is something else.
  const items = order.items !== undefined && order.items !== null;
  const list: unknown = items ? order.items : order.trackList ?? [];
  if (!Array.isArray(list) || list.length > MAX_ROWS || !list.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid order`);
  return (list as Record<string, unknown>[])
    .map((row) => ({ time: row.trackTime, description: text(items ? row.trackContent : row.trackDesc, 500) }))
    .filter((row) => row.description);
}

/**
 * The reply for one number. Any answer but `success` with status 200 is an unfinished lookup; an empty list is
 * not found. Only the order whose waybill is the number asked is read. Rows keep their wall clock, newest first,
 * and are staged by the shared wording rules. The consignee's country is kept as the destination.
 */
export function parseTonda(payload: unknown, raw: string): CarrierResult {
  const number = normalizeTondaNumber(raw);
  if (!isRecord(payload) || typeof payload.success !== 'boolean') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.success !== true || payload.status !== 200) {
    throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup${typeof payload.msg === 'string' ? `: ${text(payload.msg, 80)}` : ''}`);
  }
  const orders = payload.data;
  if (!Array.isArray(orders) || orders.length > MAX_ORDERS || !orders.every(isRecord)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  }
  if (orders.length === 0) throw new NotFoundError(CARRIER, `${PROVIDER} has no waybill under this number`);
  const order = orders.find((item) => compact(item.shipperHawbCode) === number);
  if (!order) throw new IndeterminateError(CARRIER, `${PROVIDER} answered for another number`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rowsOf(order)) {
    const local = wallClock(row.time);
    const key = JSON.stringify([local, row.description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = tondaStage(row.description);
    events.push({ local_time: local, description: row.description, ...(worded ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the waybill without a history`, { reason: 'listed' });
  // The page shows the first row as the latest; a list that comes oldest first is turned around.
  if (events.length > 1 && events[0]!.local_time! < events.at(-1)!.local_time!) events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const country = countryCode(text(order.consigneeCountryCode, 10));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source! } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    events,
  };
}
