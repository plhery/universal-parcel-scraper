/**
 * Hey Couriers' tracking service, which its tracking page asks: `tracking/package-tracking-details/`
 * with the number as `hawb`. It answers HTTP 200 JSON whatever the number. `success` is false with a
 * message for a number it does not hold ("Package not found.") and for one it holds without a scan
 * ("No delivery statuses found for this package."). Otherwise `data` echoes the number and gives its
 * current status and its statuses, each a wording and a wall clock, `DD-MM-YYYY HH:MM`, without an
 * offset. The statuses come newest first, though not always in order.
 *
 * The reader keeps each status's wording and clock, `customer_address`, the recipient's address, and a
 * delivery's `additional_info`, the driver's note. It never reads a status's `place`, the coordinates and
 * address where the driver scanned it, which on a delivery are the recipient's door. The origin, the piece
 * count and the shipment date are not kept.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { heyCouriersMappedStage, heyCouriersStage } from './status.js';

export const PROVIDER = 'Hey Couriers';
export const CARRIER = 'hey-couriers';
// A reply is under 1 kB.
export const HEY_COURIERS_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 200;
// The service matches the label's barcode exactly, and labels print it in capitals.
const NUMBER = /^[A-Z0-9]{5,40}$/;
const CLOCK = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})$/;
const NOT_FOUND = 'Package not found.';
const NO_STATUSES = 'No delivery statuses found for this package.';
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required!|Access Denied)|awsWafCookieDomainList|g-recaptcha|h-captcha/i;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Hey Couriers number: the label's barcode, spaces removed and upper-cased. */
export function normalizeHeyCouriersNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.normalize('NFKC').replace(/\s+/g, '').toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters and digits`);
  return number;
}

/** A status's wall clock, and its order among the statuses. */
function readClock(value: unknown): { local_time: string; order: number } | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const local = `${match[3]}-${match[2]}-${match[1]}T${match[4]}:${match[5]}:00`;
  const order = Date.parse(`${local}Z`);
  // Date.parse rolls 30 February over; the round trip refuses it.
  return Number.isNaN(order) || new Date(order).toISOString().slice(0, 19) !== local ? null : { local_time: local, order };
}

/** The parcel's statuses, newest first, on their wall clocks. */
export function parseHeyCouriersReply(body: string, raw: string): CarrierResult {
  const number = normalizeHeyCouriersNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.success !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!reply.success) {
    const message = text(reply.message, 200);
    if (message === NOT_FOUND) throw new NotFoundError(PROVIDER);
    if (message === NO_STATUSES) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without a status`, { reason: 'listed' });
    throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the parcel up`);
  }
  const data = reply.data;
  if (!isRecord(data) || !Array.isArray(data.statuses) || data.statuses.length > MAX_EVENTS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a parcel without its statuses`);
  }
  if (text(data.hawb, 64) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);

  const events: CarrierEvent[] = [];
  const order = new Map<CarrierEvent, number>();
  const notes = new Map<CarrierEvent, string>();
  for (const row of data.statuses) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
    const description = text(row.status, 200);
    if (!description) continue;
    const clock = readClock(row.updated_at);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
    const staged = heyCouriersStage(description);
    const event: CarrierEvent = { local_time: clock.local_time, description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    order.set(event, clock.order);
    notes.set(event, text(row.additional_info, 300));
    events.push(event);
  }
  // Newest first; statuses of one minute keep the reply's order.
  const position = new Map(events.map((event, index) => [event, index]));
  events.sort((a, b) => order.get(b)! - order.get(a)! || position.get(a)! - position.get(b)!);

  const summary = text(data.current_status, 200);
  const newest = events[0];
  // The current status is the result's when the map lists it; otherwise the newest staged status decides.
  const listed = summary ? heyCouriersMappedStage(summary) : undefined;
  const scanned = events.find((event) => event.stage);
  const stage = (listed ?? scanned?.stage) as Stage | undefined;
  const source = listed ? 'carrier_map' : scanned?.stage_source;
  if (!newest && !listed) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without a status`, { reason: 'listed' });
  const lastText = summary || newest?.description;
  const address = text(data.customer_address, 300);
  const handover = stage === 'delivered' ? events.find((event) => event.stage === 'delivered') : undefined;
  const note = handover && notes.get(handover);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source ?? 'carrier_map' } : {}),
    ...(lastText ? { last_status_text: lastText } : {}),
    last_update: null,
    last_update_local: typeof newest?.local_time === 'string' ? newest.local_time : null,
    expected_delivery: null,
    ...(address ? { receiver_address: address } : {}),
    ...(note ? { delivery_note: note } : {}),
    ...(newest ? {} : { summary_only: true }),
    events,
  };
}
