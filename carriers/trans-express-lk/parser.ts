/**
 * Trans Express's tracker. Its page asks one of two services without a session, by the parcel's kind:
 *
 * - cash-on-delivery parcels: `api.transexpress.lk/api/v1/tracking?waybill_id=<number>`, which answers
 *   `{status_code, data: [{key: 'order_details', value: [...]}, {key: 'tracking_history', value: [...]}]}`, its
 *   rows oldest first with `status_name`, `status_created_at` and `remarks`, and HTTP 422 for a waybill it does not
 *   hold;
 * - domestic parcels: `domestic.transexpress.lk/order-tracking?waybill_id=<number>`, which answers HTTP 201 with
 *   `data.status_history` rows (`name`, `added_date`, `remarks`), and HTTP 200 with `errors` for a waybill it does
 *   not hold.
 *
 * Both name an unknown waybill invalid. The reader keeps each row's status and time and drops the customer, the
 * client and the remarks, which can name people. Times are wall clocks in Sri Lanka.
 */
import { InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Trans Express';
export const TRANS_EXPRESS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The tracker's own check: a waybill ID has 8 or 9 digits.
const NUMBER = /^\d{8,9}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i;
const INVALID = /invalid/i;

/** Trans Express rows carry wording without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Trans Express waybill ID without spaces. */
export function normalizeTransExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 32 ? raw.replace(/\s+/g, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybill IDs have 8 or 9 digits`);
  return number;
}

/** Whether a service's validation errors name the waybill invalid, as both do for one they do not hold. */
export function namesWaybillInvalid(errors: unknown): boolean {
  if (!isRecord(errors) || !Array.isArray(errors.waybill_id)) return false;
  return errors.waybill_id.some((message) => typeof message === 'string' && INVALID.test(message));
}

function readClock(value: unknown): { when: Pick<CarrierEvent, 'time' | 'local_time'>; order: number } | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const local = `${match[1]}T${match[2]!.length === 5 ? `${match[2]}:00` : match[2]}`;
  if (match[3]) {
    const instant = explicitOffsetTime(`${local}${match[3]}`);
    return instant ? { when: { time: instant.iso }, order: instant.timestamp } : null;
  }
  const order = Date.parse(`${local}Z`);
  return Number.isNaN(order) || new Date(order).toISOString().slice(0, 19) !== local ? null : { when: { local_time: local }, order };
}

/** A parcel's rows, newest first, from either service's names for a row's status and time. */
function result(rows: unknown, status: string, time: string): CarrierResult {
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned a parcel without its rows`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    // A row without a status records a change the page shows as N/A.
    const description = text(row[status], 200);
    if (!description) continue;
    const clock = readClock(row[time]);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const key = JSON.stringify([clock.when, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    const event: CarrierEvent = { ...clock.when, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    order.set(event, clock.order);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; for one time, the later row in the reply first.
  events.reverse();
  events.sort((a, b) => order.get(b)! - order.get(a)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording:language' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    expected_delivery: null,
    events,
  };
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** The cash-on-delivery service's answer for a waybill it holds. */
export function parseTransExpressCod(body: string, raw: string): CarrierResult {
  normalizeTransExpressNumber(raw);
  const reply = json(body);
  if (!isRecord(reply) || !Array.isArray(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const part = (reply.data as unknown[]).find((item) => isRecord(item) && item.key === 'tracking_history');
  if (!isRecord(part)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a parcel without its rows`);
  return result(part.value ?? [], 'status_name', 'status_created_at');
}

/** The domestic service's answer for a waybill it holds. */
export function parseTransExpressDomestic(body: string, raw: string): CarrierResult {
  normalizeTransExpressNumber(raw);
  const reply = json(body);
  if (!isRecord(reply) || !isRecord(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  return result(reply.data.status_history ?? [], 'name', 'added_date');
}
