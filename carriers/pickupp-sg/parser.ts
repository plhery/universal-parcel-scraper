/**
 * Pickupp Singapore's public order reply, `gateway.sg.pickupp.io/v2/public/backbone/order/`, which
 * the merchant portal's tracking page reads as `data.order`. The order names its Pickupp number
 * among `reference_numbers` (`{ key: 'PICKUPP', value }`) and lists its timeline in
 * `old_order_timeline`, each entry an `action` code with its `time`, a `subject` and an `object`.
 * An order the gateway does not hold gets HTTP 400 with error type 020023, "Order ID not found".
 *
 * The order also carries its pick-up and drop-off waypoints with their contacts, addresses and
 * coordinates, and the courier assigned, none of which is read.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { pickuppSgAction } from './status.js';

export const PROVIDER = 'Pickupp Singapore';
export const CARRIER = 'pickupp-sg';
export const TIMEZONE = 'Asia/Singapore';
// An order with its waypoints and a long timeline is a few kilobytes.
export const PICKUPP_SG_MAX_BYTES = 512 * 1024;

const NUMBER = /^PU\d{12}SG$/;
const NOT_FOUND = '020023';
const ACTION = /^[a-z][a-z_]{0,40}$/;
const MAX_EVENTS = 300;
const CHALLENGE = /<html|cf-turnstile|captcha|Request blocked|Access Denied/i;

type Json = Record<string, unknown>;
const record = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A Pickupp Singapore order number: PU, twelve digits and SG. */
export function normalizePickuppSgNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/[\s.-]+/g, '').toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Pickupp Singapore order numbers are PU, twelve digits and SG');
  return number;
}

function readJson(text: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Pickupp Singapore answered with a browser check');
    throw new SchemaError(PROVIDER, 'Pickupp Singapore returned an invalid reply');
  }
}

/** The Pickupp number among the order's references, or null when it names none. */
function pickuppNumber(order: Json): string | null {
  const references = order.reference_numbers;
  if (!Array.isArray(references)) throw new SchemaError(PROVIDER, 'Pickupp Singapore returned an order without its references');
  const own = references.filter((reference): reference is Json => record(reference) && reference.key === 'PICKUPP');
  if (own.length > 1) throw new SchemaError(PROVIDER, 'Pickupp Singapore returned an order with two Pickupp numbers');
  const value = own[0]?.value;
  return typeof value === 'string' && value ? value : null;
}

function readEvent(entry: unknown, index: number): { index: number; at: number; stage?: Stage; event: CarrierEvent } {
  if (!record(entry) || typeof entry.action !== 'string' || !ACTION.test(entry.action)) {
    throw new SchemaError(PROVIDER, 'Pickupp Singapore returned an invalid timeline entry');
  }
  const time = explicitOffsetTime(entry.time);
  if (!time) throw new SchemaError(PROVIDER, 'Pickupp Singapore returned an invalid timeline entry');
  // The portal shows a courier's pick-up attempt that names no place as a pending pick-up.
  const pending = entry.action === 'pickup_attempt' && entry.subject === 'agent' && entry.object_id === '';
  const action = pickuppSgAction(pending ? 'pending_pickup' : entry.action);
  return { index, at: time.timestamp, ...(action ? { stage: action.stage } : {}), event: {
    time: time.iso,
    description: action?.label ?? clean(entry.action, 40),
    provider_code: entry.action,
    ...(action ? { stage: action.stage, stage_source: 'carrier_map' } : {}),
  } };
}

/** The gateway's reply for one order number, with its HTTP status. */
export function parsePickuppSg(text: string, raw: string, status = 200): CarrierResult {
  const number = normalizePickuppSgNumber(raw);
  const body = readJson(text);
  if (!record(body) || !record(body.meta)) throw new SchemaError(PROVIDER, 'Pickupp Singapore returned an unexpected reply');
  if (status === 400) {
    if (body.meta.code === 400 && body.meta.error_type === NOT_FOUND) throw new NotFoundError(PROVIDER, 'Pickupp Singapore does not hold this order');
    throw new TransportError(PROVIDER, 'Pickupp Singapore refused the request', { status });
  }
  if (status !== 200 || body.meta.code !== 200) throw new SchemaError(PROVIDER, 'Pickupp Singapore returned an unexpected reply');
  const order = record(body.data) ? body.data.order : null;
  if (!record(order)) throw new SchemaError(PROVIDER, 'Pickupp Singapore returned a reply without an order');
  const shown = pickuppNumber(order);
  if (!shown) throw new SchemaError(PROVIDER, 'Pickupp Singapore returned an order without the number asked');
  if (shown.toUpperCase() !== number) throw new IndeterminateError(PROVIDER, 'Pickupp Singapore answered for another order');

  const timeline = order.old_order_timeline;
  if (!Array.isArray(timeline) || timeline.length > MAX_EVENTS) throw new SchemaError(PROVIDER, 'Pickupp Singapore returned an order without its timeline');
  // Newest first; entries of one instant keep the later entry first.
  const entries = timeline.map(readEvent)
    .sort((left, right) => right.at - left.at || right.index - left.index);
  const events = entries.map(({ event }) => event);
  const current = entries.find((entry) => entry.stage)?.stage;
  const newest = events[0];
  return {
    // An order lists its creation first; one without any entry yet is read as pending.
    status: current ? languageStageStatus(current) : 'pending',
    ...(current ? { current_stage: current, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest?.description ?? null,
    last_update: newest?.time ?? null,
    expected_delivery: null,
    timezone: TIMEZONE,
    ...(newest ? {} : { summary_only: true }),
    events,
  };
}
