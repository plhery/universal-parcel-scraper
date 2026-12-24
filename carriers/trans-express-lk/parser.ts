/**
 * Trans Express's tracker answers `{data: {...}}` for a waybill it holds, cash-on-delivery and domestic parcels alike:
 * the parcel's `waybillId`, its `status` with `statusChangeDate`, and its `trackingHistory`, whose rows name their
 * state in `newStatus` and their time in `changedAt`. A waybill it does not hold is an `error` saying so, with HTTP 400.
 *
 * The page accepts several names for a row's state and time, and shows the parcel's own state when it has no rows; the
 * reader does the same. Times without an offset are wall clocks in Sri Lanka, as the page reads them.
 */
import { InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, transExpressState, transExpressWayBack } from './status.js';

export const PROVIDER = 'Trans Express';
export const TRANS_EXPRESS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The tracker's own field takes up to 20 letters, digits, hyphens and underscores; every waybill it describes holds digits.
const NUMBER = /^(?=.*\d)[A-Z0-9](?:[_-]?[A-Z0-9]){5,19}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i;
const NOT_HELD = /^no order found\b/i;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const first = (max: number, ...values: unknown[]) => values.map((value) => text(value, max)).find(Boolean) ?? '';

/** A Trans Express waybill number in capitals without spaces. */
export function normalizeTransExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/\s+/g, '').toUpperCase() : '';
  if (!NUMBER.test(number) || number.length > 20) {
    throw new InvalidInputError(PROVIDER, `${PROVIDER} waybill numbers have 6 to 20 letters and digits`);
  }
  return number;
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** Whether the tracker's refusal says it holds no such waybill. */
export function namesWaybillUnknown(body: string): boolean {
  const reply = json(body);
  return isRecord(reply) && !reply.data && NOT_HELD.test(text(reply.error, 200));
}

function readClock(value: string): { when: Pick<CarrierEvent, 'time' | 'local_time'>; order: number } | null {
  const match = CLOCK.exec(value);
  if (!match) return null;
  const local = `${match[1]}T${match[2]!.length === 5 ? `${match[2]}:00` : match[2]}`;
  if (match[3]) {
    const instant = explicitOffsetTime(`${local}${match[3]}`);
    return instant ? { when: { time: instant.iso }, order: instant.timestamp } : null;
  }
  const order = Date.parse(`${local}Z`);
  return Number.isNaN(order) || new Date(order).toISOString().slice(0, 19) !== local ? null : { when: { local_time: local }, order };
}

/** A row's state as the page words it: RECEIVED_AT_HO and OUT_FOR_DELIVERY read as words. */
function wording(state: string): string {
  if (transExpressState(state) === 'received at ho') return 'Received at HO return item';
  if (!/^[A-Z]+(?:_[A-Z]+)*$/.test(state)) return state;
  const words = state.replace(/_/g, ' ').toLowerCase().replace(/\bho\b/g, 'HO');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function weight(...values: unknown[]): number | null {
  const kilograms = values.map((value) => (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : value))
    .find((value): value is number => typeof value === 'number' && value > 0 && value < 2000);
  return kilograms ?? null;
}

/** The tracker's answer for a waybill it holds. */
export function parseTransExpress(body: string, raw: string): CarrierResult {
  const number = normalizeTransExpressNumber(raw);
  const reply = json(body);
  const parcel = isRecord(reply) && isRecord(reply.data) ? (isRecord(reply.data.data) ? reply.data.data : reply.data) : null;
  if (!parcel) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (text(parcel.waybillId, 40).toUpperCase() !== number) throw new SchemaError(PROVIDER, `${PROVIDER} returned another parcel`);
  const history = parcel.trackingHistory ?? [];
  if (!Array.isArray(history) || history.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned a parcel without its rows`);

  const rows: unknown[] = history.length ? history : [{ newStatus: parcel.status, changedAt: first(40, parcel.statusChangeDate, parcel.orderDate) }];
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const state = first(200, row.newStatus, row.toStatusName, row.status);
    // A row without a state records a remark or a change the page cannot name.
    if (!state) continue;
    const clock = readClock(first(40, row.changedAt, row.changed_at, row.timestamp));
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const description = wording(state);
    const note = first(500, row.comment, row.remark);
    const key = JSON.stringify([clock.when, description, note]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = statusMap.stage(null, state);
    const worded = classifyWording(description, 'in_transit');
    const location = /sorting/i.test(state) ? text(parcel.sortingCenter, 160) : '';
    const event: CarrierEvent = { ...clock.when, description, ...(note ? { original_description: `${description}: ${note}` } : {}),
      ...(location ? { location } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' } : worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}),
      ...(transExpressWayBack(state) ? { return_state: 'under_way' } : {}) };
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
  const customer = isRecord(parcel.customer) ? parcel.customer : {};
  const receiver = first(160, parcel.customerName, customer.name);
  const street = first(300, parcel.deliveryAddress, customer.address);
  // The town and its district, unless the address names them already.
  const town = [...new Set([text(parcel.city, 80), text(parcel.district, 80)])]
    .filter((name) => name && !street.toLowerCase().includes(name.toLowerCase())).join(', ');
  const address = [street, town].filter(Boolean).join('\n');
  const shop = text(parcel.clientName, 160);
  const kilograms = weight(parcel.measuredWeight, parcel.weight);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording:language' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    expected_delivery: null,
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(shop ? { sender_name: shop } : {}),
    ...(kilograms !== null ? { weight_kg: kilograms } : {}),
    events,
  };
}
