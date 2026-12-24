/**
 * First Logistics' trace page. Its script asks `/fprocess/trace.php?trc=<number>` without a session and draws the
 * JSON reply: the shipment's details, the consignee with the latest status (`consignee.last_status`), and its rows
 * (`last_status.track_history`), newest first, each with a status, a date and time, a city and who received it. A
 * number it does not hold gets `{"Error": "Shipment tidak ditemukan !"}`.
 *
 * The reader keeps each row's status, time and city, the service, the shipper, the consignee with their address, who
 * received a delivered shipment and the estimate while it is on its way. It drops the sender's contact, the weight,
 * which the page shows without its unit, the delivery photo and the messages. Times are wall clocks at the scanning city.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { firstLogisticsCode, statusMap } from './status.js';

export const PROVIDER = 'First Logistics';
export const FIRST_LOGISTICS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The page calls it a HAWB number and gives no layout.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,30}$/;
const MISSING = /tidak ditemukan|not found/i;
// A date, year first or last, and a time.
const YEAR_FIRST = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const YEAR_LAST = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A First Logistics number in upper case, without spaces. */
export function normalizeFirstLogisticsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/g, '').toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 30 letters, digits and dashes`);
  return number;
}

/** A row's wall clock, and its order. */
function readClock(value: string): { local: string; order: number } | null {
  const first = YEAR_FIRST.exec(value);
  const last = first ? null : YEAR_LAST.exec(value);
  const parts = first ? [first[1], first[2], first[3], first[4], first[5], first[6]]
    : last ? [last[3], last[2], last[1], last[4], last[5], last[6]] : null;
  if (!parts) return null;
  const [year, month, day, hour, minute, second] = parts.map((part) => (part ?? '0').padStart(2, '0'));
  const local = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const order = Date.parse(`${local}Z`);
  return Number.isNaN(order) || new Date(order).toISOString().slice(0, 19) !== local ? null : { local, order };
}

/** The shipment's rows, newest first, staged by the page's wordings or the shared rules. */
export function parseFirstLogisticsReply(body: string, raw: string): CarrierResult {
  normalizeFirstLogisticsNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (Object.hasOwn(reply, 'Error')) {
    if (MISSING.test(text(reply.Error, 200))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
  }
  const latest = isRecord(reply.consignee) ? reply.consignee.last_status : undefined;
  const rows = isRecord(latest) ? latest.track_history : undefined;
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment without its rows`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.status, 300);
    if (!description) continue;
    const clock = readClock(text(row.date_time, 40));
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const location = text(row.city, 120);
    const key = JSON.stringify([clock.local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const code = firstLogisticsCode(description);
    const mapped = code ? statusMap.stage(code, description) : undefined;
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    const event: CarrierEvent = { local_time: clock.local, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' } : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    order.set(event, clock.order);
    events.push(event);
  }
  // The shipment is booked, but without a row to show.
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order, newest first, breaks ties.
  events.sort((a, b) => order.get(b)! - order.get(a)!);
  const newest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const service = text(reply.service, 80);
  const consignee = reply.consignee as Record<string, unknown>;
  const sender = text(reply.shipper, 160);
  const receiver = text(consignee.consignee_name, 160);
  const town = [text(consignee.destination_district, 80), text(consignee.destination_city, 80)].filter(Boolean).join(', ');
  const address = [text(consignee.address, 300), town].filter(Boolean).join('\n');
  const signer = stage === 'delivered' ? text((latest as Record<string, unknown>).receiver, 160) : '';
  const estimate = stage === 'delivered' || stage === 'returned' ? null : /^(\d{4})-(\d{2})-(\d{2})(?![\d-])/.exec(text(reply.dlv_estimate, 40));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time!,
    expected_delivery: estimate ? calendarDay(Number(estimate[1]), Number(estimate[2]), Number(estimate[3])) : null,
    ...(service ? { service_name: service } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}
