/**
 * Deliveright's tracker. The tracking page at app.deliveright.com/gh-lite/tracking/{id} asks
 * `/api/track?order_tracking_id=` for an order's tracking id, which answers the order under `data`:
 * its tracking id (`order_tracking_id`), a status code (`status`), its tracking items (`tracking`,
 * each an event type code and a time) and its delivery (`delivery`: the scheduled day and the
 * estimated arrival on the delivery round). An id it does not hold gets HTTP 404 with a JSON error.
 *
 * The page lists the tracking items whose event type it marks public, by the name its script gives
 * the type. Those, the order's status, the delivery's day and estimated arrival, the retailer's, the
 * customer's and the driver's names, the delivery address and the service are read: e-mails, phones,
 * photos, the retailer's address and the line items are left in the reply.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { deliverightEventName, deliverightEventStage, deliverightOrderName, deliverightOrderStage, deliverightWayBack, statusMap } from './status.js';

export const PROVIDER = 'Deliveright';
// An order's reply is tens of kilobytes; photos and documents come as references.
export const DELIVERIGHT_MAX_BYTES = 1024 * 1024;
const MAX_EVENTS = 1000;
// A tracking id: 4 to 64 letters, digits, hyphens and underscores, with a digit. Its case is kept.
const NUMBER = /^(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{4,64}$/;
// "2025-11-21T14:45:10.000Z", with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf/i;
/** The order status of a delivery round, the only one with an estimated arrival on the page. */
const OUT_FOR_DELIVERY = 4;
/** The order statuses the page reads as finished: delivered, picked up, cancelled, rejected, damaged, returned, failed, disposed, moved to inventory. */
const FINISHED = new Set([5, 12, 6, 7, 9, 11, 20, 18, 28]);

/** The stages at which the order's manifest is the delivery round's. */
const ROUND: ReadonlySet<Stage> = new Set<Stage>(['out_for_delivery', 'failed_attempt', 'delivered']);

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const code = (value: unknown): number | null => {
  const number = typeof value === 'string' && /^-?\d{1,6}$/.test(value.trim()) ? Number(value) : value;
  return typeof number === 'number' && Number.isInteger(number) ? number : null;
};

/** A Deliveright tracking id, without spaces, in its own case. */
export function normalizeDeliverightNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} tracking ids are 4 to 64 letters and digits`);
  return number;
}

interface Clock { day: string; clock: string; instant?: string }

/** A time as Deliveright writes it: an instant when it states its offset, else a wall clock. */
function readClock(value: unknown): Clock | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const clock = `${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  const result: Clock = { day: `${match[1]}-${match[2]}-${match[3]}`, clock };
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    result.instant = new Date(`${result.day}T${clock}${offset}`).toISOString();
  }
  return result;
}

/** The scheduled delivery day: the page shows the date the value writes, whatever its offset. */
function scheduledDay(value: unknown): string | null {
  const match = DAY.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day] = match.slice(1, 4).map(Number) as [number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCMonth() === month - 1 && check.getUTCDate() === day ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/** The delivery address: its lines, then the town, state and ZIP code. */
function addressOf(value: unknown): Pick<CarrierResult, 'receiver_address'> {
  if (!isRecord(value)) return {};
  const town = [text(value.city, 80), [value.state, value.zip].map((part) => text(part, 20)).filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const lines = [text(value.address1, 160), text(value.address2, 160), town].filter(Boolean);
  return lines.length ? { receiver_address: lines.join('\n') } : {};
}

/** The order for one tracking id: the public tracking items, newest first, staged by their event types. */
export function parseDeliverightReply(body: string, raw: string): CarrierResult {
  const number = normalizeDeliverightNumber(raw);
  const trimmed = body.trim();
  if (CHALLENGE.test(trimmed.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(trimmed);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.data === null || reply.data === undefined) throw new NotFoundError(PROVIDER);
  const order = reply.data;
  if (!isRecord(order) || typeof order.order_tracking_id !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid order`);
  if (order.order_tracking_id.trim().toLowerCase() !== number.toLowerCase()) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered with another order`);
  }
  const items = order.tracking ?? [];
  if (!Array.isArray(items) || items.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of events`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const item of items) {
    if (!isRecord(item)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    const type = code(item.event_type_id);
    // The page shows the event types its script marks public, by the name it gives them; the rest stay hidden.
    const description = type === null ? undefined : deliverightEventName(type);
    if (type === null || !description) continue;
    const at = readClock(item.date);
    if (!at) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event time`);
    const when = at.instant ? { time: at.instant } : { local_time: `${at.day}T${at.clock}` };
    // Item events repeat for each piece of the order at the same time.
    const key = JSON.stringify([when, type]);
    if (seen.has(key)) continue;
    seen.add(key);
    const stage = deliverightEventStage(type);
    events.push({ ...when, description, provider_code: `event:${type}`, ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
      ...(deliverightWayBack(`event:${type}`) ? { return_state: 'under_way' as const } : {}) });
  }

  const status = code(order.status);
  const ordered = status === null ? undefined : deliverightOrderStage(status);
  if (!events.length && !ordered) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the order without tracking`, { reason: 'listed' });

  // Newest first, by instant or wall clock as each event gives it; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.reverse().sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0];
  // The order's status is Deliveright's own reading of the order; without a stage, the newest staged event leads.
  const lead = ordered ? null : leadingScan(events, statusMap);
  const stage = ordered ?? lead?.stage as Stage | undefined;
  const delivery = isRecord(order.delivery) ? order.delivery : {};
  const eta = status === OUT_FOR_DELIVERY ? readClock(delivery.estimated_eta)?.instant : undefined;
  const due = stage === 'delivered' || (status !== null && (FINISHED.has(status) || deliverightWayBack(`status:${status}`))) ? null : eta ?? scheduledDay(delivery.scheduled_date);
  const retailer = isRecord(order.retailer) ? text(order.retailer.company, 120) : '';
  // An order can tell the page to mask its customer, whom the page then hides.
  const customer = isRecord(order.customer) && order.customer.mask !== true ? order.customer : {};
  const receiver = [customer.first_name, customer.last_name].map((part) => text(part, 80)).filter(Boolean).join(' ');
  const service = text(order.service_level_name, 80);
  // The manifest is the round's.
  const driver = isRecord(order.manifest_details) && stage && ROUND.has(stage) ? text(order.manifest_details.driver_name, 120) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: ordered ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    ...(status !== null && deliverightWayBack(`status:${status}`) ? { return_state: 'under_way' as const } : {}),
    last_status_text: latest?.description ?? (status === null ? null : deliverightOrderName(status) ?? null),
    last_update: latest?.time ?? null,
    ...(latest?.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: due,
    ...(retailer ? { sender_name: retailer } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...addressOf(customer.address),
    ...courierFields([{ name: driver }]),
    ...(service ? { service_name: service } : {}),
    events,
  };
}
