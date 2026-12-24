/**
 * Big Smart's tracker. The tracking page asks `api.bigsmart.mx/api/web-tracking/{number}` for the
 * order that carries the number as its Big Smart tracking number, its reference or the shipper's
 * alternative number. The order lists its events (`data`), each with Big Smart's code and activity
 * (`status_code`), the station it left or reached (`origin_facility`, `destiny_facility`) and a wall
 * clock (`created_at`). A number it does not hold gets HTTP 404.
 *
 * The events, their stations' towns, the delivery estimate, the recipient's town and the shop are
 * read: the order's other fields are left in the reply.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { bigSmartStage, statusMap } from './status.js';

export const PROVIDER = 'Big Smart';
// An order's reply, with its stations and logos, is some tens of kilobytes.
export const BIG_SMART_MAX_BYTES = 1024 * 1024;
const MAX_EVENTS = 300;
// Big Smart's tracking numbers are digits; shippers' alternative numbers keep their own case.
const NUMBER = /^(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{4,40}$/;
// "2021-09-11 21:40:43", seconds optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]00:00(?::00)?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf/i;
// The tracker places a delivery-round event in the recipient's town when no station is named.
const ROUND = (code: number) => code > 300 && (code <= 360 || code === 370);

const squeeze = (value: string) => value.replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Big Smart tracking number or a shipper's alternative number, without spaces. */
export function normalizeBigSmartNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits, hyphens and underscores`);
  return number;
}

/** A wall clock as Big Smart writes it, or null when it is not one. */
function wallClock(value: unknown): string | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, Number(match[6] ?? 0)));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour) return null;
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** The estimate's day, when the order gives one. */
function estimateDay(value: unknown): string | null {
  const match = DAY.exec(text(value, 40));
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCDate() === Number(match[3]) ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/** A town and state, as the tracker shows a station's. */
function place(municipality: unknown, state: unknown): string {
  return [text(municipality, 80), text(state, 60)].filter(Boolean).join(', ');
}

/** The event's place: the station it left or reached, else, on a delivery round, the recipient's town. */
function eventPlace(event: Record<string, unknown>, code: number | null, order: Record<string, unknown>): string {
  for (const facility of [event.origin_facility, event.destiny_facility]) {
    if (isRecord(facility)) return place(facility.municipality, facility.state);
  }
  return code !== null && ROUND(code) ? place(order.customer_municipality, order.customer_state) : '';
}

/** Whether the order names the number as its tracking number, its reference or its alternative number. */
const namesNumber = (order: Record<string, unknown>, number: string) =>
  [order.tracking_number, order.reference_tracking_number, order.alternative_tracking_number]
    .some((value) => (typeof value === 'string' || typeof value === 'number') && squeeze(String(value)).toUpperCase() === number.toUpperCase());

/** The reply to a found lookup: the order's events, staged by Big Smart's codes, newest first. */
export function parseBigSmartReply(body: string, raw: string): CarrierResult {
  const number = normalizeBigSmartNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The tracker reads the order at the top, or under `data` when the top names no tracking number.
  const order = payload.tracking_number === undefined && isRecord(payload.data) ? payload.data : payload;
  if (order.tracking_number === undefined && order.reference_tracking_number === undefined) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without an order`);
  }
  if (!namesNumber(order, number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered with another order`);
  const logs = order.data ?? [];
  if (!Array.isArray(logs) || logs.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const log of logs) {
    if (!isRecord(log)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    const status = isRecord(log.status_code) ? log.status_code : {};
    const code = typeof status.code === 'number' && Number.isInteger(status.code) ? status.code : null;
    const description = text(status.activity, 200) || text(log.status, 200);
    if (!description) continue;
    const local_time = wallClock(log.created_at);
    if (!local_time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event time`);
    const location = eventPlace(log, code, order);
    const key = JSON.stringify([local_time, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = bigSmartStage(code === null ? null : String(code), description);
    events.push({ local_time, description, ...(location ? { location } : {}), ...(code !== null ? { provider_code: String(code) } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);

  // Newest first; events on the same clock keep the tracker's order, newest last in the reply.
  events.reverse().sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  // The page shows both: the town under "Destination", the shop in "The status of your {client} order is".
  const destination = place(order.customer_municipality, order.customer_state);
  const shop = text(order.primary_client_name, 120);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: stage === 'delivered' ? null : estimateDay(order.estimated_delivery_date),
    ...(destination ? { receiver_address: destination } : {}),
    ...(shop ? { sender_name: shop } : {}),
    events,
  };
}
