/**
 * Sumxpress's query page, `oms.sumxpress.com/#/query`, posts `{ids}` to `oms.sumxpress.com/api/v1/query-tracking2`.
 * The reply is `{code, msg, data}`: `data` lists the orders found under any of their numbers (waybill, customer
 * reference or onward number), `{orderNo, customerOrderNo, trackNo, collectNo, state, updatedAt, tbxTrackingRecord}`,
 * whose rows are `{state, action, location, operatedAt, remark}`. An empty list is a number it does not hold.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, sumxpressCodeStage, sumxpressWordingStage } from './status.js';

export const CARRIER = 'sumxpress';
export const PROVIDER = 'Sumxpress';
// An order's reply is a few kilobytes.
export const SUMXPRESS_MAX_BYTES = 512 * 1024;
const MAX_ORDERS = 20;
const MAX_ROWS = 300;
// The page splits what is typed at commas and line breaks. Taken here as one number of 5 to 40 letters, digits and hyphens.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-28T08:15:00+08:00", with a space or fractions, and an offset or not.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\.\d{1,9})?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/;
// The numbers an order is found under.
const NUMBER_FIELDS = ['orderNo', 'customerOrderNo', 'trackNo', 'collectNo'] as const;
// A row the firm withdrew; the page shows it struck out with its remark.
const WITHDRAWN = 'deleted';

const pad = (value: string) => value.padStart(2, '0');

/** A Sumxpress number, upper case and without spaces. */
export function normalizeSumxpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A time as the instant its offset names, or as a wall clock without one. */
function clock(value: unknown, what: string): { time: string } | { local_time: string } {
  const match = CLOCK.exec(clean(value, 40));
  const date = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  if (!match || !date) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid ${what}`);
  const wall = `${date}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall };
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

const sortKey = (event: CarrierEvent) => event.time ?? event.local_time ?? '';

/**
 * The reply for one number. Any code but 200 is an unfinished lookup; an empty list is not found. Only an order that
 * holds the number asked in one of its numbers is read. Rows the firm withdrew are left out; the rest keep their
 * instant, or their wall clock when no offset is written, and their place, newest first. A state the page's script
 * names stages the order and its rows; other rows are staged by the shared wording rules.
 */
export function parseSumxpress(payload: unknown, raw: string): CarrierResult {
  const number = normalizeSumxpressNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  const orders = payload.data;
  if (!Array.isArray(orders) || orders.length > MAX_ORDERS || !orders.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (orders.length === 0) throw new NotFoundError(CARRIER, `${PROVIDER} has no order under this number`);
  const bound = orders.filter((order) => NUMBER_FIELDS.some((key) => typeof order[key] === 'string' && normalizeTrackingNumber(order[key]) === number));
  // A number two orders share answers neither.
  if (bound.length !== 1) throw new IndeterminateError(CARRIER, `${PROVIDER} answered for another number`);
  const order = bound[0]!;

  const rows = order.tbxTrackingRecord ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid order`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    const code = cleanScalar(row.state, 40);
    if (code === WITHDRAWN) continue;
    const at = clock(row.operatedAt, 'row time');
    const description = clean(row.action, 500);
    if (!description) continue;
    const location = clean(row.location, 200);
    const key = JSON.stringify([at, description, location, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    const coded = code ? sumxpressCodeStage(code) : undefined;
    const worded = coded ? { stage: coded, source: 'carrier_map' } : sumxpressWordingStage(description);
    events.push({ ...at, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(worded ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  // The page lists the rows in the order they come, the latest last; they are turned newest first.
  if (events.length > 1 && sortKey(events[0]!) < sortKey(events.at(-1)!)) events.reverse();

  const code = cleanScalar(order.state, 40);
  const coded = code && code !== WITHDRAWN ? sumxpressCodeStage(code) : undefined;
  const lead = leadingScan(events, statusMap);
  const stage = coded ?? (lead?.stage as Stage | undefined);
  if (!events.length && !coded) throw new SchemaError(CARRIER, `${PROVIDER} returned an order without a known state or rows`);
  const updated = order.updatedAt === undefined || order.updatedAt === null || order.updatedAt === '' ? null : clock(order.updatedAt, 'update time');
  const latest = events[0];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: coded ? 'carrier_map' : lead!.stage_source! } : {}),
    ...(code ? { provider_code: code } : {}),
    last_status_text: latest?.description ?? code ?? null,
    last_update: updated && 'time' in updated ? updated.time : latest?.time ?? null,
    ...(updated && 'local_time' in updated ? { last_update_local: updated.local_time }
      : !updated && latest?.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
