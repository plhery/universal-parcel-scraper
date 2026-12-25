/**
 * Jańa Post's order tracker. Its page posts the track code, upper-cased, to `service/public/order_history` on
 * `api2.janapost.kz` without a session. The reply's `customInfo.orderStatus` says `NOT_FOUND` for a code it does
 * not hold, `IN_PROCESS` or `PDD_NOT_ARRIVED` for an order still on its way to the warehouse, and `TRACKED` for one
 * with history. The page draws the history's `rows` only for a tracked order, each with a `message` and an
 * `operationtime`.
 *
 * The reader keeps each row's wording and time and drops the rest of the row.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { janaPostStage, statusMap } from './status.js';

export const PROVIDER = 'Jańa Post';
export const JANA_POST_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 400;
// The page upper-cases whatever is typed and gives no layout.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
const ISO = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;
const DAY_FIRST = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/;
// Milliseconds since 1970 between 2000 and 2100.
const EPOCH_MS = [946_684_800_000, 4_102_444_800_000] as const;
const ON_THE_WAY = new Set(['IN_PROCESS', 'PDD_NOT_ARRIVED']);
// The row of a parcel on a branch's shelf names the branch, which can be its address again.
const ON_THE_SHELF = /^Your package has arrived at the 【([^】]+)】 pickup point\b.*\baddress: 【([^】]+)】$/u;
// A sorting centre goes by its town, where a branch goes by its street.
const SORTING_CENTER = /^Arrived at sorting center 【([^】]+)】$/u;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Jańa Post track code, trimmed and upper-cased as the page sends it. */
export function normalizeJanaPostNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.trim().toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} track codes are 6 to 40 letters, digits and dashes`);
  return number;
}

function wallClock(year: string, month: string, day: string, hour: string, minute: string, second = '00') {
  const local = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const order = Date.parse(`${local}Z`);
  // Date.parse rolls 30 February over; the round trip refuses it.
  return Number.isNaN(order) || new Date(order).toISOString().slice(0, 19) !== local ? null : { when: { local_time: local }, order };
}

/** A row's time: an instant that keeps its offset, or a wall clock when it states none. */
function readClock(value: unknown): { when: Pick<CarrierEvent, 'time' | 'local_time'>; order: number } | null {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < EPOCH_MS[0] || value > EPOCH_MS[1]) return null;
    return { when: { time: new Date(value).toISOString().replace('.000Z', 'Z') }, order: value };
  }
  const raw = text(value, 40);
  const iso = ISO.exec(raw);
  if (iso) {
    if (iso[7]) {
      const instant = explicitOffsetTime(raw.replace(' ', 'T'));
      return instant ? { when: { time: instant.iso }, order: instant.timestamp } : null;
    }
    return wallClock(iso[1]!, iso[2]!, iso[3]!, iso[4]!, iso[5]!, iso[6]);
  }
  const dayFirst = DAY_FIRST.exec(raw);
  return dayFirst ? wallClock(dayFirst[3]!, dayFirst[2]!, dayFirst[1]!, dayFirst[4]!, dayFirst[5]!, dayFirst[6]) : null;
}

/** The branch whose shelf the parcel waits on, or was collected from: its name, then its address. */
function pickupPoint(events: readonly CarrierEvent[], stage: Stage | undefined): string {
  const delivery = events.findIndex((event) => event.stage === 'delivered');
  const waited = stage === 'ready_for_pickup' || (stage === 'delivered' && lastMovement(events.slice(delivery + 1)) === 'ready_for_pickup');
  const shelf = waited ? events.map((event) => ON_THE_SHELF.exec(event.description ?? '')).find(Boolean) : null;
  return shelf ? [...new Set([shelf[1]!.trim(), shelf[2]!.trim()])].join('\n') : '';
}

/** The order's history, newest first, staged by its wording. */
export function parseJanaPostReply(body: string, raw: string): CarrierResult {
  normalizeJanaPostNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.result_code !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The page shows a negative result code as an error, not as a missing order.
  if (reply.result_code < 0) throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the code up`);
  const data = reply.data;
  if (!isRecord(data) || !isRecord(data.customInfo)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an order without its status`);
  const orderStatus = data.customInfo.orderStatus ?? null;
  if (orderStatus !== null && typeof orderStatus !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid order status`);
  if (orderStatus === 'NOT_FOUND') throw new NotFoundError(PROVIDER);
  // The order is booked and on its way to the warehouse; the page shows no history for it.
  if (orderStatus && ON_THE_WAY.has(orderStatus)) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  if (orderStatus !== null && orderStatus !== 'TRACKED') throw new SchemaError(PROVIDER, `${PROVIDER} returned an order status it does not draw`);
  const rows = data.rows ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an order without its history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history row`);
    const description = text(row.message, 500);
    if (!description) continue;
    const clock = readClock(row.operationtime);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history time`);
    const key = JSON.stringify([clock.when, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = janaPostStage(description);
    const town = SORTING_CENTER.exec(description)?.[1]?.trim();
    const event: CarrierEvent = { ...clock.when, ...(town ? { location: town } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    order.set(event, clock.order);
    events.push(event);
  }
  if (!events.length) {
    // A tracked order without rows is listed; no status and no rows is a reply the page does not draw.
    if (orderStatus === 'TRACKED') throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an order without status or history`);
  }

  // The page asks for the newest row first; for one time, keep the reply's order.
  const position = new Map(events.map((event, index) => [event, index]));
  events.sort((a, b) => order.get(b)! - order.get(a)! || position.get(a)! - position.get(b)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const point = pickupPoint(events, stage);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording:language' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    expected_delivery: null,
    ...(point ? { pickup_point: point } : {}),
    events,
  };
}
