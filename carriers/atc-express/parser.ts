/**
 * ATC Express's tracker. Its search page at `atc.express/search/{number}` asks
 * `atc.express/api/tracking/find/{number}`, which answers the order as JSON: its order and tracking
 * numbers (`orderNumber`, `trackNumber`), its status (`status`), the route's scans (`routes`, oldest first:
 * `routeTime`, `location`, `status` and its wording in Russian and English, `message.rus` and `message.eng`),
 * and the shop, goods and delivery address. A number it does not hold gets HTTP 404 with `status`
 * `NOT_FOUND` and the message "Трек-номер … не найден".
 *
 * The page reads a scan's time with the browser's date parser, so a time with an offset is an instant and
 * one without it a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'ATC Express';
export const ATC_EXPRESS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// ATC publishes no layout for its tracking or order numbers: 6 to 40 letters, digits and dashes, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{5,39}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// A scan's status when it is a code rather than wording.
const CODE = /^[A-Z][A-Z0-9_]{1,39}$/;

/**
 * The order's status, as the page's order card reads it: ARCHIVE is "Заказ доставлен", order delivered;
 * a duty to pay, documents to give, or a payment awaited hold it at customs. ACTIVE leaves it to the scans.
 */
const ORDER_STAGES: ReadonlyMap<string, Stage> = new Map([
  ['ARCHIVE', 'delivered'],
  ['NEED_PAYMENT', 'customs'],
  ['NEED_DOCUMENT', 'customs'],
  ['FIRST_NEED_DOCUMENT', 'customs'],
  ['PAYMENT_CONFIRMATION', 'customs'],
]);

/** ATC's scan codes are not published: the shared rules stage the scans' wording. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const bare = (value: unknown) => text(value, 64).toUpperCase().replace(/\s+/gu, '');

/** An ATC tracking or order number, upper case and without spaces. */
export function normalizeAtcExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A scan's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || minute > 59) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/** The tracker's not-found reply: `status` NOT_FOUND with its message. */
export function isAtcExpressNotFound(body: string): boolean {
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) && reply.status === 'NOT_FOUND';
  } catch {
    return false;
  }
}

/**
 * The order for the number asked: its scans newest first, staged by their wording, and the order's status.
 * The page shows the shop, the delivery address and the goods' weight in grams; the goods and the order date are dropped.
 */
export function parseAtcExpressReply(body: string, raw: string): CarrierResult {
  const number = normalizeAtcExpressNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.status === 'NOT_FOUND') throw new NotFoundError(PROVIDER);
  // The search takes either number, so the order must carry the one asked for.
  if (bare(reply.trackNumber) !== number && bare(reply.orderNumber) !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  }
  const routes = reply.routes ?? [];
  if (!Array.isArray(routes) || routes.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  const orderStatus = typeof reply.status === 'string' ? reply.status.trim().toUpperCase() : '';

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const [index, route] of routes.entries()) {
    if (!isRecord(route)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const message = isRecord(route.message) ? route.message : {};
    const code = text(route.status, 60);
    const description = text(message.rus, 300) || text(message.eng, 300) || code;
    if (!description) continue;
    const when = readClock(route.routeTime);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const location = text(route.location, 160);
    const key = JSON.stringify([when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(location ? { location } : {}),
      ...(CODE.test(code) && code !== description ? { provider_code: code } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}), tie_order: index });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply lists them oldest first, which breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : b.tie_order! - a.tie_order!));
  for (const event of events) delete event.tie_order;
  const latest = events[0]!;
  const ordered = ORDER_STAGES.get(orderStatus);
  const lead = leadingScan(events, statusMap);
  const stage = ordered ?? (lead?.stage as Stage | undefined);
  const shop = text(reply.marketplace, 200);
  const address = text(reply.address, 300);
  const grams = isRecord(reply.goods) ? reply.goods.weight : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: ordered ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(shop ? { sender_name: shop } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(typeof grams === 'number' && grams > 0 && grams <= 1_000_000 ? { weight_kg: grams / 1000 } : {}),
    events,
  };
}
