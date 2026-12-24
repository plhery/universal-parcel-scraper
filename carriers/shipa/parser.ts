import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryTimeZone } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { shipaReturning, shipaStage } from './status.js';

export const PROVIDER = 'Shipa';
// A reply is the whole order with its story, under ten kilobytes for thirty statuses.
export const SHIPA_MAX_BYTES = 512 * 1024;
// Shipa Delivery tracking numbers are SD and nine digits; the reply's barcode repeats them.
const NUMBER = /^SD\d{9}$/;
// The service's error code for an order it does not have, sent with "Order not found".
export const ORDER_NOT_FOUND = 50007;
const DELIVERED = '19';
// Out For Delivery, on the way, arrived, attempted, failed and delivered: the statuses a courier logs on the round.
const ROUND: ReadonlySet<string> = new Set(['16', '17', '18', '82', '20', DELIVERED]);
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
// Clocks before 2015 or after 2100 are not Shipa Delivery's.
const EARLIEST = Date.UTC(2015, 0, 1);
const LATEST = Date.UTC(2100, 0, 1);

/** A Shipa Delivery tracking number, in capitals; anything else is not one it issues. */
export function normalizeShipaNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Shipa Delivery tracking numbers are SD and nine digits');
  return number;
}

/** Epoch milliseconds within Shipa Delivery's years, or null. */
function epochMillis(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= EARLIEST && value < LATEST ? value : null;
}

interface Row {
  readonly event: CarrierEvent & { time: string; description: string; provider_code: string };
  readonly timestamp: number;
  readonly index: number;
  /** The courier on the round. */
  readonly courier: string;
}

/**
 * One status of the order's story: its code, name, reason, town and clock.
 * `date` is an instant in epoch milliseconds, which the page shows to the
 * second in the visitor's own zone. `details.carrier` names who has the parcel:
 * on the round that is the courier, elsewhere a hub or who collected it, which
 * is not read, as the proof photo, the schedule and the pickup manifest.
 */
function rowOf(value: unknown, index: number): Row {
  if (!isRecord(value)) throw new SchemaError(PROVIDER, 'Shipa returned an invalid story row');
  const code = cleanScalar(value.statusCode, 16);
  const name = clean(value.status, 120);
  if (!/^\d+$/.test(code) || !name) throw new SchemaError(PROVIDER, 'Shipa returned a story row without its status');
  const at = epochMillis(value.date);
  if (at === null) throw new SchemaError(PROVIDER, 'Shipa returned a story row without its clock');
  const details = value.details ?? null;
  if (details !== null && !isRecord(details)) throw new SchemaError(PROVIDER, 'Shipa returned invalid status details');
  const carrier = details?.carrier;
  // The reason comes from Shipa Delivery's own list, as "Can't reach the Customer - No Answer".
  const reason = clean(details?.failReason, 160).replace(/[\s.]+$/, '');
  const town = isRecord(carrier) ? clean(carrier.city, 80) : '';
  // Two capitals after a name in small letters are Shipa's own code for its drivers, no part of the name.
  const courier = ROUND.has(code) && isRecord(carrier) && !carrier.hub ? clean(carrier.name, 120).replace(/(?<=\p{Ll}.*)\s+\p{Lu}{2}$/u, '') : '';
  const description = reason ? `${name}: ${reason}` : name;
  const staged = shipaStage(code, name);
  return {
    event: {
      time: DateTime.fromMillis(Math.floor(at / 1000) * 1000, { zone: 'utc' }).toISO({ suppressMilliseconds: true })!,
      description, provider_code: code, ...(town ? { location: town } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
      ...(shipaReturning(code) ? { return_state: 'under_way' as const } : {}),
    },
    timestamp: at,
    index,
    courier,
  };
}

/**
 * The day the page gives as the estimated arrival, in the country of the Shipa
 * office handling the order. Like the page, none once the parcel is delivered,
 * nor once it goes back to the shop, nor when the day is already behind the newest status.
 */
function estimatedDay(payload: Record<string, unknown>, current: CarrierEvent | undefined, newest: Row | undefined): string | null {
  const eta = epochMillis(payload.dropOffEstimatedTime);
  const zone = countryTimeZone(clean(payload.subsidiaryCountry, 80));
  if (eta === null || !zone || current?.stage === 'delivered' || current?.stage === 'returned' || current?.return_state) return null;
  const day = DateTime.fromMillis(eta, { zone }).toISODate()!;
  return newest && day < DateTime.fromMillis(newest.timestamp, { zone }).toISODate()! ? null : day;
}

/**
 * The reply of Shipa Delivery's `GET .../services/whl/v2/my-packages/{number}`:
 * the order with its story, oldest first. The order must be the number asked.
 * The pickup and drop-off coordinates, the countries, the driver's location,
 * the vehicle and the support phone number in it are not read.
 */
export function parseShipa(payload: unknown, raw: string): CarrierResult {
  const number = normalizeShipaNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Shipa returned an unexpected reply');
  if (payload.code === ORDER_NOT_FOUND) throw new NotFoundError(PROVIDER);
  if (typeof payload.barcode !== 'string') throw new SchemaError(PROVIDER, 'Shipa returned an order without its barcode');
  if (normalizeTrackingNumber(clean(payload.barcode, 64)) !== number) throw new IndeterminateError(PROVIDER, 'Shipa answered for another order');
  const story = payload.orderStory ?? [];
  if (!Array.isArray(story) || story.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Shipa returned an invalid story');

  const seen = new Set<string>();
  const rows = (story as unknown[]).map(rowOf).filter((row) => {
    const key = `${row.timestamp}|${row.event.provider_code}|${row.event.description}|${row.event.location ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  // Newest first; of two statuses on one clock, the later in the story is newer.
  }).sort((left, right) => right.timestamp - left.timestamp || right.index - left.index);

  const newest = rows[0];
  if (!newest) throw new NoHistoryError(PROVIDER);
  // A follow-up status carries no stage: the status before it still says where the parcel is.
  const current = rows.find((row) => row.event.stage)?.event;
  const stage = current?.stage as Stage | undefined;
  const delivered = stage === 'delivered' ? rows.find((row) => row.event.provider_code === DELIVERED) : undefined;
  const events = rows.map((row) => row.event);
  const returning = stage === 'returned' || current?.return_state !== undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.event.description,
    last_update: newest.event.time,
    expected_delivery: estimatedDay(payload, current, newest),
    ...(delivered ? { delivered_at: delivered.event.time } : {}),
    ...(returning ? {} : courierFields(rows.map((row) => ({ name: row.courier })))),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
