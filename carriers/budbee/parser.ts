import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import { collectBy } from '../../core/result/pickup.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { stateCode, statusMap, stateText, type BudbeeOrderType } from './status.js';

export const PROVIDER = 'Budbee';
export const MAX_BYTES = 1_000_000;
const MAX_EVENTS = 100;

type Row = Record<string, unknown>;

export function normalizeBudbeeNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^(?=[A-Z]*\d)[A-Z0-9]{8,20}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Budbee requires a complete parcel ID');
  return number;
}

/**
 * A reply's shape for an error: its types and field names, two levels deep. Values are never named, nor a field
 * whose name holds anything but letters, which could be one.
 */
export function budbeeReplyShape(value: unknown, depth = 0): string {
  if (Array.isArray(value)) return `${value.length} rows${value.length && depth < 2 ? ` of ${budbeeReplyShape(value[0], depth + 1)}` : ''}`;
  if (!isRecord(value)) return value === null ? 'null' : typeof value;
  const keys = Object.keys(value).filter(key => /^[A-Za-z]{1,32}$/.test(key)).slice(0, 40);
  return `{${keys.map(key => {
    const field = value[key];
    return depth < 2 && (Array.isArray(field) || isRecord(field)) ? `${key}: ${budbeeReplyShape(field, depth + 1)}` : key;
  }).join(', ')}}`;
}

const unread = (what: string, value: unknown) => new SchemaError(PROVIDER, `Budbee returned ${what} in an unknown layout (${budbeeReplyShape(value)})`);

/** Budbee's own answer that the link does not open the parcel: a wrong or expired code. */
export const refusedLink = (how: string) =>
  new IndeterminateError(PROVIDER, `Budbee did not accept the tracking link (${how})`, { reason: 'session_rejected' });

const ENVELOPE: ReadonlySet<string> = new Set(['status', 'payload', 'errorCode', 'errorMsg']);

/** One reply's JSON without its envelope, which the locker routes leave out, as the tracker's own client reads it. */
export function budbeePayload(status: number, body: string, what: string): Row {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    if (/^\s*</.test(body)) throw new ChallengeError(PROVIDER, `Budbee answered with a page instead of ${what} (HTTP ${status})`);
    // A refusal can come without a body.
    if (status === 401 || status === 403) throw refusedLink(`HTTP ${status}`);
    throw new SchemaError(PROVIDER, `Budbee returned ${what} without JSON (HTTP ${status})`);
  }
  if (status === 401 || status === 403) throw refusedLink(`HTTP ${status}`);
  if (!isRecord(value)) throw unread(what, value);
  if (!('payload' in value) || !Object.keys(value).every(key => ENVELOPE.has(key))) {
    if (status === 404) throw new IndeterminateError(PROVIDER, `Budbee has no ${what}`, { reason: 'portal_not_found' });
    return value;
  }
  if (value.errorCode === 'ORDER_NOT_FOUND') throw new IndeterminateError(PROVIDER, 'Budbee knows no parcel under this ID', { reason: 'portal_not_found' });
  if (value.status !== 'COMPLETED' || !isRecord(value.payload)) {
    const code = clean(value.errorCode, 40);
    throw new IndeterminateError(PROVIDER, `Budbee gave no ${what}${/^[A-Z_]+$/.test(code) ? ` (${code})` : ` (${budbeeReplyShape(value)})`}`);
  }
  return value.payload;
}

/** The kind of order behind a parcel ID and the language its tracker opens in, from the page's first request. */
export function budbeeOrder(payload: Row): { type: BudbeeOrderType; locale: string | null } {
  const type = clean(payload.type, 40);
  if (type !== 'BOX' && type !== 'DELIVERY') {
    throw new SchemaError(PROVIDER, `Budbee returned an unknown kind of order (${/^[A-Z_]+$/.test(type) ? type : budbeeReplyShape(payload)})`);
  }
  const locale = clean(payload.defaultLocale, 8);
  return { type, locale: /^[a-z]{2}_[A-Z]{2}$/.test(locale) ? locale : null };
}

const record = (value: unknown): Row => (isRecord(value) ? value : {});
const time = (value: unknown): string | null => explicitOffsetTime(value)?.iso ?? null;
/** A text the tracker shows; asterisks stand for one it hides. */
const shown = (value: unknown, length = 160): string => {
  const text = clean(value, length);
  return /^\**$/.test(text) ? '' : text;
};

/** An address on up to three lines: a name, the street, then the postcode and town. */
function address(value: unknown): string {
  const place = record(value);
  return [shown(place.name), shown(place.street), [shown(place.postalCode, 16), shown(place.city)].filter(Boolean).join(' ')].filter(Boolean).join('\n');
}

const ON_THE_WAY: ReadonlySet<Stage | undefined> = new Set<Stage>(['registered', 'accepted', 'in_transit', 'out_for_delivery']);

/** What both kinds of order state alike, bound to the parcel and to an accepted link. */
function currentState(order: Row, type: BudbeeOrderType, state: unknown, id: string) {
  // Without its code, the tracker still shows part of an order under its ID alone: that reply is refused.
  if (order.authorized !== true) throw refusedLink(`authorized: ${typeof order.authorized === 'boolean' ? order.authorized : typeof order.authorized}`);
  if (![order.token, order.orderToken].some(token => typeof token === 'string' && normalizeTrackingNumber(token) === normalizeTrackingNumber(id))) {
    throw new IndeterminateError(PROVIDER, 'Budbee did not confirm this parcel for the tracking link');
  }
  const name = clean(state, 40);
  if (!/^[A-Za-z]+$/.test(name)) throw unread('an order', order);
  const code = stateCode(type, name);
  // A return is the recipient's own parcel to the shop: the shop receiving it ends it.
  const goesToShop = record(order.consignment).type === 'RETURN';
  const collected = order.pickedUpFromMerchant === true || record(order.orderLocation).parcelsPickedUpFromMerchant === true;
  const mapped = statusMap.stage(code, '');
  // The state stays `NotStarted` after Budbee has collected the parcel from the shop.
  const stage = mapped === 'registered' && collected && name === 'NotStarted' ? 'accepted' : mapped === 'returned' && goesToShop ? 'delivered' : mapped;
  const text = stage === 'accepted' ? 'Picked up from the merchant' : stateText(type, name);
  const merchant = goesToShop ? '' : shown(record(order.merchant).name);
  const recalled = record(order.recall).recalled === true && stage !== 'returned' && stage !== 'delivered';
  return { code, stage, text, goesToShop,
    result: {
      status: stage ? languageStageStatus(stage) : 'unknown', ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
      ...(merchant ? { sender_name: merchant } : {}), ...(recalled ? { return_state: 'under_way' as const } : {}),
    } satisfies CarrierResult };
}

function recipient(consumer: unknown, home: unknown): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
  const name = shown(record(consumer).name);
  const place = address({ ...record(home), name: undefined });
  return { ...(name ? { receiver_name: name } : {}), ...(place ? { receiver_address: place } : {}) };
}

/** A locker order's current state, without its history. */
export function parseBudbeeLocker(order: Row, id: string): CarrierResult {
  const { code, stage, text, goesToShop, result } = currentState(order, 'BOX', order.status, id);
  const collectedAt = stage === 'delivered' ? time(order.deliveredAt) : null;
  const locker = address(order.lockerAddress);
  const country = goesToShop ? null : countryCode(record(order.lockerAddress).countryCode);
  const eta = ON_THE_WAY.has(stage) ? time(order.eta) : null;
  return { ...result, last_status_text: text, provider_code: code, last_update: collectedAt,
    ...(collectedAt ? { delivered_at: collectedAt } : {}), ...(eta ? { expected_delivery: eta } : {}),
    ...(locker && !goesToShop && (stage === 'ready_for_pickup' || stage === 'delivered') ? { pickup_point: locker } : {}),
    ...collectBy(stage, time(order.latestPickupDate) ?? clean(order.latestPickupDate, 10)),
    ...(goesToShop ? {} : recipient(order.consumer, order.consumerAddress)), ...(country ? { destination_country: country } : {}),
    summary_only: true, events: [] };
}

/** The locker order's history added to its current state. */
export function withLockerHistory(order: CarrierResult, payload: Row): CarrierResult {
  if (!Array.isArray(payload.history) || payload.history.length > 500) throw unread('a history', payload);
  const events = payload.history.map(row => {
    const at = isRecord(row) ? time(row.timestamp) : null;
    const description = isRecord(row) ? clean(row.message, 1000) : '';
    if (!isRecord(row) || !at || !description) throw unread('a history', payload);
    const place = [shown(row.city), shown(row.countryCode, 3)].filter(Boolean).join(', ');
    const known = statusMap.stage(null, description);
    const read = known ? { stage: known, stage_source: 'carrier_map' } : classifyWording(description);
    // The tracker marks a step that failed, whatever its words.
    const step = row.state === 'FAILED' ? { stage: 'exception', stage_source: 'carrier_map' }
      // A parcel brought to the locker is not one its recipient has.
      : read.stage === 'delivered' && order.current_stage !== 'delivered' ? {}
        : { stage: read.stage, stage_source: 'stage_source' in read ? read.stage_source : read.source };
    return { time: at, description, ...(place ? { location: place } : {}), ...step };
  }).sort((left, right) => Date.parse(right.time) - Date.parse(left.time));
  if (!events.length) return order;
  const result = { ...order };
  delete result.summary_only;
  delete result.provider_code;
  return { ...result, last_status_text: events[0]!.description, last_update: events[0]!.time, events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}) };
}

/** A message of the door tracker, whose text can hold Markdown: a picture is dropped, emphasis and links keep their words. */
const message = (value: unknown): string => clean(clean(value, 4000).replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, ''), 1000);

/** A door order: its current state as the newest scan, and the messages the tracker shows beside it, which carry no state. */
export function parseBudbeeDoor(payload: Row, id: string): CarrierResult {
  const order = isRecord(payload.conspectus) ? payload.conspectus : payload;
  const { code, stage, text, goesToShop, result } = currentState(order, 'DELIVERY', record(order.status).state, id);
  const at = time(record(order.status).date);
  const messages: CarrierEvent[] = (Array.isArray(order.events) ? order.events.slice(0, 500) : []).filter(isRecord)
    .flatMap(row => {
      const sent = time(row.date);
      const description = message(row.message);
      return sent && description ? [{ time: sent, description }] : [];
    });
  const events: CarrierEvent[] = [...(at ? [{ time: at, description: text, provider_code: code, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) }] : []), ...messages]
    .sort((left, right) => Date.parse(right.time!) - Date.parse(left.time!)).slice(0, MAX_EVENTS);
  const window = ON_THE_WAY.has(stage) ? record(order.consignment) : {};
  const from = time(window.start);
  const to = time(window.stop) ?? from;
  const country = goesToShop ? null : countryCode(record(order.address).countryCode);
  return { ...result, last_status_text: text, last_update: at, ...(stage === 'delivered' && at ? { delivered_at: at } : {}),
    ...(to ? { expected_delivery: to } : {}), ...(from && to && from !== to ? { expected_delivery_from: from } : {}),
    ...(goesToShop ? {} : recipient(order.consumer, order.address)), ...(country ? { destination_country: country } : {}),
    // The order states where it stands and not each scan before.
    ...(at ? { history_truncated: true } : { provider_code: code, summary_only: true }), events };
}
