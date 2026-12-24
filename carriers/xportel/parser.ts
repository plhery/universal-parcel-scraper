/**
 * Xportel's tracker. Its page asks `api.xportel.com/api/external/order-tracking/order-number/<number>` and draws
 * the reply: the order's current status, its timeline of milestones (`code`, `displayName`, `timestamp`,
 * `completed`), each with the delivering carrier's checkpoints (`message`, `status`, `timestamp`, `location`), and
 * the last-mile carrier (`last_mile`) with its number (`trackingNumber`). An order the tracker does not hold gets
 * HTTP 404 with an error whose message says the order was not found; the API once answered it with HTTP 500 and the
 * message as the error itself.
 *
 * The page reads a time without an offset as UTC, so the reader does too. It leaves out an exception or loss
 * milestone without checkpoints; such a milestone is a step the order may still reach, so the reader skips it too.
 */
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, xportelMappedStage } from './status.js';

export const PROVIDER = 'Xportel';
export const XPORTEL_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 400;
// The page's examples are XP and eleven digits; it gives no rule, so 6 to 30 letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const CODE = /^[A-Z][A-Z_ ]{1,40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;
// Milestones the page shows only with checkpoints.
const NEEDS_CHECKPOINTS = new Set(['EXCEPTION', 'LOST']);
const NOT_FOUND = /order not found/i;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An Xportel order number, upper case and without spaces. */
export function normalizeXportelNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

/** An instant: one that states its offset keeps it, and one without is UTC, as the page reads it. */
function readTime(value: unknown): { iso: string; timestamp: number } | null {
  const raw = text(value, 40);
  const match = ISO.exec(raw);
  if (!match) return null;
  return explicitOffsetTime(match[1] ? raw.replace(' ', 'T') : `${raw.replace(' ', 'T')}Z`);
}

/**
 * The answer to an error status: not found when the API says the order is not, in its error's message or as the
 * error itself. Otherwise a 404 means the tracker moved, and a 500 is inconclusive.
 */
export function readXportelError(body: string, status: 404 | 500): never {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch { /* an error page */ }
  const error = isRecord(reply) ? reply.error : undefined;
  if (NOT_FOUND.test(isRecord(error) ? text(error.message, 300) : text(error, 300))) throw new NotFoundError(PROVIDER);
  if (status === 404) throw new TransportError(PROVIDER, `${PROVIDER} tracker moved`, { status });
  throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the order up`);
}

/** The last-mile carrier's number, when Xportel names a carrier the catalog tracks and the number is one of its own. */
function handoff(reply: Record<string, unknown>, own: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const name = text(reply.last_mile, 64);
  const partner = name ? carrierIdFromName(name) : undefined;
  const number = normalizeTrackingNumber(text(reply.trackingNumber, 64));
  if (!partner || partner === 'xportel' || !number || number === own || !/^[A-Z0-9]{6,40}$/.test(number)) return {};
  return (detectCarrierMatch(number).candidates as string[]).includes(partner) ? { delivery_carrier: partner, delivery_tracking_number: number } : {};
}

/** The country the order goes to, and its town until a checkpoint names it. */
function destinationOf(reply: Record<string, unknown>, events: readonly CarrierEvent[]): Pick<CarrierResult, 'receiver_address' | 'destination_country'> {
  const drop = isRecord(reply.dropDetails) ? reply.dropDetails : {};
  const [city, state, country] = [text(drop.city, 80), text(drop.state, 40), countryCode(drop.country)];
  const named = events.some(({ location }) => location?.toUpperCase().includes(city.toUpperCase()));
  return { ...(city && !named ? { receiver_address: [city, state].filter(Boolean).join(', ') } : {}),
    ...(country ? { destination_country: country } : {}) };
}

/** The order's checkpoints and reached milestones, newest first, staged by their milestones. */
export function parseXportelReply(body: string, raw: string): CarrierResult {
  const number = normalizeXportelNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || !Array.isArray(reply.timeline)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an order without a timeline`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  const add = (instant: { iso: string; timestamp: number }, description: string, location: string, code: string) => {
    const key = JSON.stringify([instant.iso, description, location, code]);
    if (seen.has(key)) return;
    seen.add(key);
    const stage = xportelMappedStage(code);
    const event: CarrierEvent = { time: instant.iso, description, ...(location ? { location } : {}), provider_code: code,
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    order.set(event, instant.timestamp);
    events.push(event);
    if (events.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many checkpoints`);
  };
  for (const milestone of reply.timeline) {
    if (!isRecord(milestone)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone`);
    const code = text(milestone.code, 48).toUpperCase();
    if (!CODE.test(code)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a milestone without a code`);
    const checkpoints = milestone.checkpoints ?? [];
    if (!Array.isArray(checkpoints)) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid checkpoints`);
    for (const checkpoint of checkpoints) {
      if (!isRecord(checkpoint)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid checkpoint`);
      const description = text(checkpoint.message, 500) || text(checkpoint.status, 200);
      if (!description) continue;
      const instant = readTime(checkpoint.timestamp);
      if (!instant) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid checkpoint time`);
      add(instant, description, text(checkpoint.location, 160), code);
    }
    // A milestone reached without checkpoints, such as the booking, is a row of its own.
    if (checkpoints.length || NEEDS_CHECKPOINTS.has(code) || !milestone.timestamp) continue;
    const instant = readTime(milestone.timestamp);
    if (!instant) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone time`);
    add(instant, text(milestone.displayName, 200) || code, '', code);
  }
  // Xportel holds the order, but it has reached no milestone yet.
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => order.get(b)! - order.get(a)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    expected_delivery: null,
    ...destinationOf(reply, events),
    ...handoff(reply, number),
    events,
  };
}
