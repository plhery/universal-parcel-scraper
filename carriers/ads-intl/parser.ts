/**
 * ADS International's tracker. Its page asks `wp-json/ads/v1/tracking?type=waybill&number=<number>` without a
 * session. A found number gets `{ok: true, shipments: [...]}`, each shipment with its waybill, current status,
 * booking and delivery dates, origin, destination, consignee, service, packages and a `history` of rows, each
 * with a date, a time, an activity and a location. A number it does not hold gets HTTP 404 with
 * `{ok: false, error: {code: "not_found"}}`.
 *
 * The reader keeps the waybill, the consignee, the destination, the service, the current status and the history's
 * dated activities and places. It drops the packages and the booking details.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'ADS International';
export const ADS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 400;
const MAX_SHIPMENTS = 20;
// The page takes up to 64 characters and gives no layout.
const NUMBER = /^(?=[A-Za-z-]*\d)[A-Za-z0-9-]{4,40}$/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const YEAR_FIRST = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
// Malaysia writes the day first.
const DAY_FIRST = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;
const MONTH_NAMED = /^(\d{1,2})[ -]([A-Za-z]{3})[A-Za-z]*[ -,]+(\d{4})$/;
const CLOCK = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp])\.?[Mm]\.?)?$/;

/** ADS's history carries wording without codes. The shared rules stage it. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const pad = (value: number) => String(value).padStart(2, '0');

/** An ADS waybill number, without surrounding spaces. */
export function normalizeAdsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.trim() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 4 to 40 letters, digits and dashes`);
  return number;
}

function readDate(raw: string): [number, number, number] | null {
  let match = YEAR_FIRST.exec(raw);
  if (match) return [Number(match[1]), Number(match[2]), Number(match[3])];
  match = DAY_FIRST.exec(raw);
  if (match) return [Number(match[3]), Number(match[2]), Number(match[1])];
  match = MONTH_NAMED.exec(raw);
  if (match) {
    const month = MONTHS.indexOf(match[2]!.toLowerCase());
    return month < 0 ? null : [Number(match[3]), month + 1, Number(match[1])];
  }
  return null;
}

/** A row's wall clock from its date and time, or its date alone when it has no time. */
function readClock(date: unknown, time: unknown): { local: string; order: number } | null {
  const day = readDate(text(date, 40));
  if (!day) return null;
  const [year, month, dayOfMonth] = day;
  const local = `${year}-${pad(month)}-${pad(dayOfMonth)}`;
  const check = new Date(Date.UTC(year, month - 1, dayOfMonth));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== dayOfMonth) return null;
  const rawTime = text(time, 20);
  if (!rawTime) return { local, order: check.getTime() };
  const clock = CLOCK.exec(rawTime);
  if (!clock) return null;
  let hour = Number(clock[1]);
  const minute = Number(clock[2]);
  const second = Number(clock[3] ?? 0);
  if (clock[4]) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (/p/i.test(clock[4]) ? 12 : 0);
  }
  if (hour > 23 || minute > 59 || second > 59) return null;
  return { local: `${local}T${pad(hour)}:${pad(minute)}:${pad(second)}`, order: check.getTime() + ((hour * 60 + minute) * 60 + second) * 1000 };
}

/** The shipment the number names: the one with that waybill, or the only one. */
function pickShipment(shipments: unknown[], number: string): Record<string, unknown> {
  const valid = shipments.filter(isRecord);
  if (valid.length !== shipments.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  const wanted = normalizeTrackingNumber(number);
  const same = valid.find((shipment) => normalizeTrackingNumber(text(shipment.waybillNumber, 64)) === wanted);
  if (same) return same;
  if (valid.length === 1) return valid[0]!;
  throw new SchemaError(PROVIDER, `${PROVIDER} returned several shipments for one waybill`);
}

/** The shipment's history, newest first, staged by its wording. */
export function parseAdsReply(body: string, raw: string): CarrierResult {
  const number = normalizeAdsNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || reply.ok !== true || !Array.isArray(reply.shipments) || !reply.shipments.length || reply.shipments.length > MAX_SHIPMENTS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  const shipment = pickShipment(reply.shipments, number);
  const waybill = text(shipment.waybillNumber, 64);
  const current = text(shipment.currentStatus, 300);
  const history = shipment.history;
  if (!waybill || !current || !Array.isArray(history) || history.length > MAX_EVENTS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment the page does not draw`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  for (const row of history) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history row`);
    const description = text(row.activity, 500);
    if (!description) continue;
    const clock = readClock(row.date, row.time);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history time`);
    const location = text(row.location, 160);
    const key = JSON.stringify([clock.local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    const event: CarrierEvent = { local_time: clock.local, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    order.set(event, clock.order);
    events.push(event);
  }

  const service = text(shipment.service, 80);
  const consignee = text(shipment.consignee, 120), destination = text(shipment.destination, 120);
  const extra: Partial<CarrierResult> = {
    ...(consignee ? { receiver_name: consignee } : {}),
    ...(destination ? { receiver_address: destination } : {}),
    ...(normalizeTrackingNumber(waybill) !== normalizeTrackingNumber(number) ? { canonical_tracking_number: waybill } : {}),
    ...(service ? { service_name: service } : {}),
  };
  // The shipment is booked, but its history is empty.
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; for one time, keep the reply's order.
  const position = new Map(events.map((event, index) => [event, index]));
  events.sort((a, b) => order.get(b)! - order.get(a)! || position.get(a)! - position.get(b)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording:language' } : {}),
    last_status_text: current,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...extra,
    events,
  };
}
