/**
 * SWISS WorldCargo's Offer and Order portal, Accelya's cargo portal that Emirates SkyCargo also runs.
 * Its Search & Track box posts the waybill's eleven digits to the order search, which names the
 * booking that holds the waybill; the booking lists the waybill's milestones, the latest first, each
 * with its Cargo-IMP code, its wording with the flight, its station and the station's wall clock
 * (`statusDate.achieved`).
 */
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { arrivalStages, swissWorldCargoStage, swissWorldCargoWording } from './status.js';

export const PROVIDER = 'swiss-worldcargo';
export const PREFIX = '724';
export const SWISS_WORLDCARGO_MAX_BYTES = 1_000_000;

const AIRPORT = /^[A-Z]{3}$/;
const CODE = /^[A-Z]{3,4}$/;
const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
const MAX_ITEMS = 50;
const MAX_MILESTONES = 500;

/** SWISS's prefix 724, then an eight-digit serial ending in the first seven digits' remainder by seven. */
export function normalizeSwissWorldCargoNumber(raw: string): string {
  const input = typeof raw === 'string' && raw.length <= 32 ? raw.trim() : '';
  const [, serial = ''] = /^(?:724[\s-]?)?(\d{4}\s?\d{4})$/.exec(input) ?? [];
  const digits = serial.replace(/\s/gu, '');
  if (!digits || !hasMod7CheckDigit(digits)) {
    throw new InvalidInputError(PROVIDER, 'Enter a SWISS WorldCargo air waybill beginning with 724');
  }
  return PREFIX + digits;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const field = (node: unknown, key: string): unknown => isRecord(node) ? node[key] : undefined;

/** The JSON of a reply, or a changed service. */
export function readJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    throw new SchemaError(PROVIDER, 'SWISS WorldCargo returned unreadable JSON', { cause });
  }
}

/** The bearer token the guest sign-in returns. */
export function guestToken(data: unknown): string {
  const token = isRecord(data) && typeof data.access_token === 'string' ? data.access_token : '';
  if (!/^[\w.~+/=-]{16,4096}$/.test(token) || String(field(data, 'token_type')).toLowerCase() !== 'bearer') {
    return invalid('SWISS WorldCargo no longer signs guests in with a bearer token');
  }
  return token;
}

/** The waybill an order item names, as prefix and serial. */
function waybillOf(item: Record<string, unknown>): string {
  const document = field(field(field(item, 'productInfo'), 'airCapacity'), 'documentInfo');
  return `${cleanScalar(field(document, 'documentPrefix'), 3)}${cleanScalar(field(document, 'documentNumber'), 8)}`;
}

function itemsOf(orders: unknown[]): Record<string, unknown>[] {
  const items = orders.flatMap((order): unknown[] => {
    const list: unknown = field(field(order, 'orderItems'), 'orderItem');
    return Array.isArray(list) ? list as unknown[] : invalid('SWISS WorldCargo returned an order without items');
  });
  if (items.length > MAX_ITEMS) return invalid('SWISS WorldCargo returned too many order items');
  return items.filter(isRecord);
}

/** The order item for the requested waybill, preferring one still in force. */
function itemFor(items: Record<string, unknown>[], number: string): Record<string, unknown> {
  const matching = items.filter(item => waybillOf(item) === number);
  if (!matching.length) throw new IndeterminateError(PROVIDER, 'SWISS WorldCargo answered without the requested air waybill');
  const inForce = (item: Record<string, unknown>) => field(item.status, 'voided') !== true && field(item.status, 'cancelled') !== true;
  return matching.find(inForce) ?? matching[0]!;
}

const succeeded = (data: unknown): data is { data: unknown } => isRecord(data) && data.status === 'success';

/**
 * Reads `POST /orders/actions/search?view=summary`: the booking that holds the waybill, whose
 * reference opens its milestones. The search answers a waybill without a booking with HTTP 404 and
 * `BOOKING_NOT_FOUND`, which the adapter reads before this.
 */
export function bookingReference(data: unknown, number: string): string {
  if (!succeeded(data)) return invalid('SWISS WorldCargo returned an unreadable search');
  const orders = field(data.data, 'order');
  if (!Array.isArray(orders)) return invalid('SWISS WorldCargo returned a search without orders');
  const item = itemFor(itemsOf(orders), number);
  const reference = cleanScalar(field(item.reference, 'bookingReferenceNumber'), 20);
  return /^\d{1,15}$/.test(reference) ? reference : invalid('SWISS WorldCargo returned a booking without its reference');
}

/** The search's not-found answer, which the page words "There is no matching result found for your shipment reference." */
export function bookingNotFound(data: unknown): boolean {
  const errors = field(data, 'errors');
  return field(data, 'status') === 'failure' && Array.isArray(errors)
    && errors.some(error => field(error, 'error_code') === 'BOOKING_NOT_FOUND');
}

/** A milestone's station time, checked as a real date and time, without an offset. */
function wallClock(value: unknown): string | null {
  const match = WALL_CLOCK.exec(clean(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || minute > 59) return null;
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}`;
}

function eventOf(milestone: unknown): CarrierEvent & { description: string } {
  if (!isRecord(milestone)) return invalid('SWISS WorldCargo returned an invalid milestone');
  const code = clean(field(milestone.code, 'code'), 10).toUpperCase();
  if (!CODE.test(code)) return invalid('SWISS WorldCargo returned an invalid milestone code');
  const localTime = wallClock(field(milestone.statusDate, 'achieved'));
  if (!localTime) return invalid('SWISS WorldCargo returned an unreadable milestone time');
  const station = clean(field(milestone.station, 'code'), 10).toUpperCase();
  const stage = swissWorldCargoStage(code);
  return {
    // The station's wall clock, as the page shows it by default.
    local_time: localTime,
    description: clean(field(milestone.code, 'description'), 300) || swissWorldCargoWording(code) || code,
    provider_code: code,
    ...(AIRPORT.test(station) && { location: station }),
    ...(stage && { stage, stage_source: 'carrier_map' as const }),
  };
}

/**
 * Reads `GET /orders/b<booking reference>`: the booking's order item for the waybill, with its
 * milestones in the reply's own sequence, the latest first, each on its station's clock.
 */
export function parseSwissWorldCargo(data: unknown, number: string): CarrierResult {
  if (!succeeded(data) || !isRecord(data.data)) return invalid('SWISS WorldCargo returned an unreadable booking');
  const item = itemFor(itemsOf([data.data]), number);
  const milestones = field(field(item.fulfillmentInfo, 'serviceInfo'), 'milestone') ?? [];
  if (!Array.isArray(milestones) || milestones.length > MAX_MILESTONES) return invalid('SWISS WorldCargo returned invalid milestones');

  const destination = clean(field(field(field(item.productInfo, 'airCapacity'), 'destination'), 'code'), 10).toUpperCase();
  const seen = new Set<string>();
  // Stations write on their own clocks, so the reply's order is the history's order.
  const events = milestones.map(eventOf).filter(event => {
    const key = JSON.stringify([event.provider_code, event.description, event.local_time, event.location]);
    return !seen.has(key) && Boolean(seen.add(key));
  });
  for (const event of events) {
    // A notice or a delivery away from the destination is a step on the way.
    if (AIRPORT.test(destination) && event.location && event.location !== destination && arrivalStages.has(event.stage as Stage)) {
      event.stage = 'in_transit';
    }
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, 'SWISS WorldCargo lists the air waybill without milestones', { reason: 'listed' });
  // A milestone recorded after the delivery does not take it back.
  const current = events.find(event => event.stage === 'delivered') ?? events.find(event => event.stage) ?? events[0]!;
  const stage = current.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: 'carrier_map' }),
    last_status_text: current.description,
    ...(current.provider_code && { provider_code: current.provider_code }),
    last_update: null,
    last_update_local: current.local_time!,
    expected_delivery: null,
    events,
  };
}
