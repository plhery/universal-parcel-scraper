/**
 * FIMILE's tracker. The tracking page at fimile.com posts the numbers as `trackingNumbers` to
 * `www.fimile.com/api/website/tracking/query`, which answers `code` 200 and a row per number: the
 * number (`trackingNumber`), whether it holds it (`exists`, null for an unknown number), the kind of
 * shipment (`businessType`) and the events (`events`). An event has a type (`eventType`, else `type`
 * or the freight partner's `status`), a time (`eventTime`), a place (`city`, `state`, `country`, or
 * the same in `eventLocation`) and, without a type the page knows, its own text (`rawEventText`).
 * A number it holds nothing for gets a row with no events, which the page words "No Tracking
 * Information".
 *
 * The page shows a parcel's event time on the clock its visitor picks, and a freight event's time
 * as it comes: a time with an offset is an instant, one without a wall clock.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { fimileCode, fimileReturnAtWarehouse, fimileStage, fimileWording, isFimileCode, snakeCode, statusMap } from './status.js';

export const PROVIDER = 'FIMILE';
export const FIMILE_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// FIMILE publishes no layout: 6 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// The CDN's and the usual browser checks.
const CHALLENGE = /acw_sc__v2|aliyun_waf|_waf_|<title>\s*Just a moment|cf-turnstile|captcha/i;
// The lists the page reads the events from, in its order.
const EVENT_LISTS = ['trackingEventDetails', 'events', 'eventList', 'eventDetails', 'trackingEvents', 'trackingEventList'] as const;
// Event types the page leaves off the timeline: internal hand-offs, exceptions it shows another way, freight allocation.
const HIDDEN = new Set(['multiple_delivery_failures', 'delivery_failed_multiple', 'abnormal_scan', 'mis_sorted_package', 'address_exception',
  'fedex_transferred', 'fed_ex_transferred', 'fedex_lost', 'fed_ex_lost', 'trunk_transport', 'unallocated', 'allocated']);
// The page's reading of an event without a type, by its icon or its status code.
const ICONS: Readonly<Record<string, string>> = { delivered: 'delivered', truck: 'out_for_delivery', warehouse: 'warehouse_received', created: 'order_created', failed: 'failed' };
const EVENT_STATUSES: Readonly<Record<string, string>> = { d1: 'delivered', od: 'out_for_delivery', af: 'warehouse_received' };
// The reasons the page names for a failed delivery, by code.
const REASONS: Readonly<Record<string, string>> = {
  UA: 'Unable to access', NSP: 'Nowhere safe place to leave package', BA: 'Bad address', MAN: 'Missing apartment number/House number',
  CCR: 'Customer cannot be reached', BC: 'Business closed', DBW: 'Delayed due to bad weather', MER: 'Missing en route', CRF: 'Customer refuse',
};

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const first = (max: number, ...values: unknown[]) => values.map((value) => text(value, max)).find(Boolean) ?? '';

/** A FIMILE number, upper case and without spaces. */
export function normalizeFimileNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters, digits and hyphens`);
  return number;
}

/** An event's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 946_684_800_000) return { time: new Date(value).toISOString() };
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/** The event type the page reads an event as, or undefined when it has none. */
function eventCode(event: Record<string, unknown>): string | undefined {
  const typed = first(80, event.eventType, event.type);
  if (typed) {
    const code = fimileCode(typed);
    if (code === 'exception_cancel' && text(event.remark, 80).toUpperCase() === 'SHIPMENT CANCELLED') return 'canceled';
    return code;
  }
  const marked = ICONS[text(event.iconType, 40)] ?? EVENT_STATUSES[snakeCode(text(event.eventStatus, 40))];
  if (marked) return marked;
  // The freight partner's status, when the page has a wording for it.
  const status = text(event.status, 80);
  return status && isFimileCode(status) ? fimileCode(status) : undefined;
}

/** Whether the page leaves the event off the timeline. */
function hidden(code: string | undefined, event: Record<string, unknown>): boolean {
  if (!code) return false;
  const remark = text(event.remark, 200).toLowerCase();
  return HIDDEN.has(code) || (code === 'order_created' && remark.includes('dms:ltl')) || (code === 'info' && remark === 'estimated delivery');
}

/** The event's town, state and country, as the page joins them. Street addresses are left out. */
function place(event: Record<string, unknown>): string {
  const located = isRecord(event.eventLocation) ? event.eventLocation : {};
  const parts = [first(80, event.city, located.city), first(80, event.state, event.stateProvince, located.stateProvince),
    first(40, event.country, event.countryCode, located.countryCode)].filter(Boolean);
  return parts.length ? parts.join(', ') : text(event.warehouseName, 120);
}

/** The event's wording as the page shows it, with the reason it names for a failed delivery. */
function wording(code: string | undefined, event: Record<string, unknown>): string {
  const own = code ? fimileWording(code) : undefined;
  if (!own) return first(300, event.rawEventText, event.status, event.eventStatus, event.eventType, event.type);
  const reason = code === 'failed' || code === 'delivery_failed'
    ? REASONS[first(20, event.exceptionReasonCode, event.exception_reason_code, event.reasonCode, event.reason_code).toUpperCase()]
    : undefined;
  return reason ? `${own}: ${reason}` : own;
}

// Where the page says a parcel was left, by the words it shows for its driver's choices.
const LEFT_AT: ReadonlyMap<string, string> = new Map([['frontdoor', 'Front Door'], ['frontporch', 'Front Porch'], ['backdoor', 'Back Door'],
  ['sidedoor', 'Side Door'], ['garage', 'Garage'], ['mailroom', 'Mailroom'], ['reception', 'Reception'], ['office', 'Office'],
  ['warehouse', 'Warehouse'], ['other', 'Other']]);

/** The first value filled and not masked, as the page picks it. */
const unmasked = (...values: unknown[]): string => values.map((value) => text(value, 120)).find((value) => value && !/[*＊]/.test(value)) ?? '';

/** Where the parcel was left and who took it, which the page shows on the delivery's event. */
function handover(event: Record<string, unknown>): Pick<CarrierResult, 'delivery_note' | 'signed_by'> {
  const place = unmasked(event.receiptLocation, event.deliverLocation, event.deliveryLocation, event.deliveryLocationName, event.signLocation);
  const signer = unmasked(event.receiverName, event.recipientName, event.consignee, event.consigneeName);
  const note = LEFT_AT.get(place.replace(/[^a-z0-9]/gi, '').toLowerCase()) ?? place;
  return { ...(note ? { delivery_note: note } : {}), ...(signer ? { signed_by: signer } : {}) };
}

/** The row for one number: the events newest first, staged by their type or wording. */
export function parseFimileReply(body: string, raw: string): CarrierResult {
  const number = normalizeFimileNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000)) && !body.trimStart().startsWith('{')) {
    throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  }
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.code !== 200 || reply.error) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const rows = Array.isArray(reply.data) ? reply.data : isRecord(reply.data) ? [reply.data] : null;
  if (!rows) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  const row = rows.find((candidate): candidate is Record<string, unknown> => isRecord(candidate)
    && squeeze(first(64, candidate.trackingNumber, candidate.TrackingNumber)) === number);
  if (!row) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  const list = EVENT_LISTS.map((key) => row[key]).find((value) => value !== undefined && value !== null) ?? [];
  if (!Array.isArray(list) || list.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of events`);
  if (!list.length) {
    if (row.exists === true) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    throw new NotFoundError(PROVIDER);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const sources = new Map<CarrierEvent, Record<string, unknown>>();
  for (const event of list) {
    if (!isRecord(event)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    const code = eventCode(event);
    if (hidden(code, event)) continue;
    const description = wording(code, event);
    if (!description) continue;
    const when = readClock(event.eventTime ?? event.eventDateTime ?? event.time);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event time`);
    const location = place(event);
    const key = JSON.stringify([when, code, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = code ? fimileStage(code) : undefined;
    const worded = mapped || (code && fimileWording(code)) ? null : classifyWording(description, 'in_transit');
    const staged = mapped ? { stage: mapped, source: 'carrier_map' } : worded && worded.source !== 'none' ? worded : null;
    const scan: CarrierEvent = { ...when, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
      ...(code && fimileReturnAtWarehouse(code) ? { return_state: 'under_way' as const } : {}) };
    sources.set(scan, event);
    events.push(scan);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, as the page sorts a parcel's events; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(stage === 'delivered' && lead ? handover(sources.get(lead)!) : {}),
    events,
  };
}
