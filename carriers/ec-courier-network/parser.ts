/**
 * EC Express Courier Network's tracker. Its tracking page, ecnetwork.co.uk/order-list/<number>, reads
 * `GET backend.ecnetwork.co.uk/api/order/track/<number>`, which answers `{order}`: the order's number
 * (`trackingNumber`), its status, its expected delivery, how many of its events it has reached
 * (`activeEvent`) and its events (`trackingEvents`: `eventStatus` as the code and the reason, "D1/NS",
 * `eventDateTime`, `eventReason` and `eventLocation`). A number it does not hold gets HTTP 404
 * `{"success":false,"message":"Order not found"}`.
 *
 * Event times are the backend's instants, with their offset. The sender's name and the recipient's name
 * and address are read. Their contacts, the delivery location's map, the proof of delivery's images, the
 * order's note and each event's additional information are not.
 */
import { DateTime } from 'luxon';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { statusGapNote } from '../../core/status/statusMap.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { ecnReason, ecnStage, ecnStatusName, statusMap } from './status.js';

export const PROVIDER = 'EC Express Courier Network';
export const CARRIER = 'ec-courier-network';
// An order's reply is a few kilobytes.
export const ECN_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
const ZONE = 'Europe/London';
// The tracker takes any order number: 5 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
// Cloudflare's browser check, or LiteSpeed's reCAPTCHA in front of the backend.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|challenges\.cloudflare\.com|<title>\s*(?:Just a moment|Attention Required)|lsrecap|recaptcha/i;
const MISSING = /^order not found\.?$/i;
// Stages with no delivery ahead of the parcel.
const SETTLED: ReadonlySet<Stage> = new Set(['delivered', 'returned']);

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An order number, upper case and without spaces, as the library asks it. */
export function normalizeEcnNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters and digits`);
  return number;
}

/** The London day the page shows for an expected delivery, or null. */
function day(value: unknown): string | null {
  const raw = text(value, 40);
  const date = DAY.test(raw) ? DateTime.fromISO(raw, { zone: 'utc' }) : explicitOffsetTime(raw) ? DateTime.fromISO(raw, { setZone: true }).setZone(ZONE) : null;
  return date?.isValid ? date.toISODate() : null;
}

/** The reply's JSON, after a browser check and a non-JSON answer are told apart from a reply. */
function readJson(body: string, httpStatus: number): unknown {
  try {
    return JSON.parse(body);
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status: httpStatus });
    if (httpStatus === 200) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
    throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: httpStatus });
  }
}

/** Whether the event at this index is one the page shows as reached. */
function reached(activeEvent: unknown, index: number, count: number): boolean {
  // The page marks the first `activeEvent` events, and always the first. A word there marks them all, and
  // an order without the field states no progress.
  if (activeEvent === undefined || activeEvent === null) return true;
  const reachedCount = typeof activeEvent === 'string' && activeEvent !== '' && Number.isNaN(Number(activeEvent))
    ? count : Number(activeEvent) || 0;
  return index === 0 || index < reachedCount;
}

/** The sender's name, and the recipient's name, town and country. */
function parties(order: Record<string, unknown>): Partial<CarrierResult> {
  const recipient = isRecord(order.recipient) ? order.recipient : {};
  const place = isRecord(recipient.address) ? recipient.address : {};
  const [sender, name] = [text(isRecord(order.sender) ? order.sender.name : '', 160), text(recipient.name, 160)];
  // The page draws the address as "city, state postcode, country", without a street.
  const address = [text(place.city, 80), [text(place.state, 80), text(place.postalCode, 20)].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const country = countryCode(place.country);
  return { ...(sender ? { sender_name: sender } : {}), ...(name ? { receiver_name: name } : {}),
    ...(address ? { receiver_address: address } : {}), ...(country ? { destination_country: country } : {}) };
}

/**
 * The reply for one number, by its HTTP status: 200 the order, 404 "Order not found" an unknown
 * number, and anything else a refusal or an unavailable tracker.
 */
export function parseEcnReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  const number = normalizeEcnNumber(raw);
  const reply = readJson(body, httpStatus);
  if (httpStatus === 404 && isRecord(reply)) {
    if (MISSING.test(text(reply.message, 200))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`, { status: httpStatus });
  }
  if (httpStatus === 400) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`, { status: httpStatus });
  if (httpStatus !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: httpStatus });
  const order = isRecord(reply) ? reply.order : undefined;
  if (!isRecord(order)) {
    if (isRecord(reply) && reply.success === false) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without an order`);
  }
  if (typeof order.trackingNumber !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an order without its number`);
  if (order.trackingNumber.toUpperCase().replace(/\s+/gu, '') !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  const scans = order.trackingEvents ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of events`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  scans.forEach((scan, index) => {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    const code = text(scan.eventStatus, 20);
    // The page leaves out an event without a code, and greys the events after the reached ones.
    if (!code || !reached(order.activeEvent, index, scans.length)) return;
    if (scan.eventDateTime === null || scan.eventDateTime === undefined || scan.eventDateTime === '') return;
    const time = explicitOffsetTime(scan.eventDateTime);
    if (!time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event time`);
    const reasonCode = text(scan.eventReason, 10) || (code.split('/')[1] ?? '').trim();
    const reason = reasonCode ? ecnReason(reasonCode, code) : undefined;
    const name = ecnStatusName(code) ?? code;
    const description = reason ? `${name}. ${reason}` : name;
    const place = isRecord(scan.eventLocation) ? scan.eventLocation : {};
    const location = [text(place.city, 80), text(place.stateProvince, 80), text(place.countryCode, 10)].filter(Boolean).join(', ');
    const key = JSON.stringify([time.timestamp, code, description, location]);
    if (seen.has(key)) return;
    seen.add(key);
    const mapped = ecnStage(code);
    // A code the map leaves without a stage on purpose keeps none.
    const worded = mapped || statusGapNote(statusMap, code, '') ? null : classifyWording(description, 'in_transit');
    const staged = mapped ? { stage: mapped, source: 'carrier_map' } : worded && worded.source !== 'none' ? worded : null;
    events.push({ time: time.iso, description, ...(location ? { location } : {}), provider_code: code,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  });
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the order without an event`, { reason: 'listed' });

  // The page lists the events oldest first: newest first here, the later of two at one instant first.
  events.reverse();
  events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  // A collection order's date is the collection's, not a delivery's.
  const expected = order.isForCollection === true || (stage && SETTLED.has(stage)) ? null
    : day(order.rescheduledDeliveryDate) ?? day(order.estimatedDeliveryDate);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: expected,
    ...parties(order),
    events,
  };
}
