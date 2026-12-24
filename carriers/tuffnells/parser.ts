/**
 * Tuffnells' tracker. The tracking page at tuffnells.co.uk posts `{trackingNumber}` to its Supabase
 * function `track`, which answers the consignment: its number (`trackingNumber`), its status, its scans
 * (`events`: `created_at`, `status`, `description`, `location`, `reason`), its journey, its delivery
 * window and, when another network delivers it, that partner's tracking link (`deliveryPartner`). A
 * number it does not hold gets HTTP 404 and an `error` naming the number.
 *
 * Scans carry the database's instants, with their offset. The photos, the signature's picture and
 * every coordinate are not read.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import { normalizeTrackingNumber, parseTrackingInput } from '../../core/detection/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { windowEstimate } from '../../core/result/window.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, tuffnellsReason, tuffnellsStage, tuffnellsStatusName } from './status.js';

export const PROVIDER = 'Tuffnells';
export const CARRIER = 'tuffnells';
// A consignment's reply is a few kilobytes.
export const TUFFNELLS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// TN and ten digits, or a booking reference the tracker also takes: 5 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const TRACKING_NUMBER = /^TN\d{10}$/;
// An ISO instant with its offset, as Postgres writes a timestamptz: "2026-10-12T07:41:00.123456+00:00".
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}(?::?\d{2})?)$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|challenges\.cloudflare\.com|<title>\s*(?:Just a moment|Attention Required)/i;
const VERIFICATION = /turnstile|captcha|challenge|verify you are human/i;
const MISSING = /\bcan(?:'|’|no)?t find\b|\bnot found\b/i;
// A parcel with these statuses has no delivery ahead of it.
const SETTLED: ReadonlySet<string> = new Set(['delivered', 'cancelled', 'returned']);

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Tuffnells number, upper case and without spaces, as the tracking page sends it. */
export function normalizeTuffnellsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are TN and ten digits, or a booking reference`);
  return number;
}

/** A scan's instant; a time without its offset is a changed reply. */
function instant(value: unknown): string {
  const match = INSTANT.exec(text(value, 40));
  if (match) {
    const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
    const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
    if (check.getUTCMonth() === month - 1 && check.getUTCDate() === day && check.getUTCHours() === hour) {
      const fraction = (match[7] ?? '').padEnd(3, '0').slice(0, 3);
      const offset = match[8] === 'Z' ? 'Z' : match[8]!.replace(/^([+-]\d{2}):?(\d{2})?$/, (_, hours: string, minutes?: string) => `${hours}:${minutes ?? '00'}`);
      const parsed = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}.${fraction}${offset}`);
      if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    }
  }
  throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
}

/** A calendar day the reply gives as YYYY-MM-DD, or null. */
function day(value: unknown): string | null {
  const match = DAY.exec(text(value, 20));
  if (!match) return null;
  const [year, month, date] = match.slice(1, 4).map(Number) as [number, number, number];
  const check = new Date(Date.UTC(year, month - 1, date));
  return check.getUTCMonth() === month - 1 && check.getUTCDate() === date ? match[0] : null;
}

/** The delivery the page shows: the planned window's day with its hours, else the delivery window's last day and its first. */
function estimate(reply: Record<string, unknown>): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const window = isRecord(reply.window) ? day(reply.window.date) : null;
  if (window) {
    const { start, end } = reply.window as Record<string, unknown>;
    const slot = windowEstimate(`${window} ${text(start, 8)}`, `${window} ${text(end, 8)}`);
    return slot.expected_delivery ? slot : { expected_delivery: window };
  }
  const range = isRecord(reply.deliveryWindow) ? reply.deliveryWindow : null;
  const last = range ? day(range.to) : null;
  const first = range ? day(range.from) : null;
  if (!last) return { expected_delivery: null };
  return { expected_delivery: last, ...(first && first < last ? { expected_delivery_from: first } : {}) };
}

/** The number and carrier the delivery partner's tracking link names, read by the catalog's link rules. */
function deliveryPartner(value: unknown): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const url = isRecord(value) && typeof value.trackingUrl === 'string' && value.trackingUrl.length <= 2_000 ? value.trackingUrl.trim() : '';
  if (!/^https?:\/\//i.test(url)) return {};
  const match = parseTrackingInput(url);
  if (match.source !== 'link' || match.confidence !== 'high' || match.carrier === 'unknown' || match.carrier === CARRIER) return {};
  const number = normalizeTrackingNumber(match.trackingNumber);
  return /^[A-Z0-9]{4,40}$/.test(number) ? { delivery_carrier: match.carrier, delivery_tracking_number: number } : {};
}

/**
 * What the page's header, driver card and proof of delivery say: the service, the town with its postcode district, the
 * driver of a parcel out for delivery by first name, and who signed or why it was left without a signature.
 */
function details(reply: Record<string, unknown>, events: CarrierEvent[]): Partial<CarrierResult> {
  const service = text(reply.service, 80);
  const [town, district] = [text(reply.to, 160), text(reply.deliveryPostcodeDistrict, 8)];
  const address = district ? `${town} ${district}`.trim() : events.some((event) => event.location === town) ? '' : town;
  const courier = reply.status === 'out_for_delivery' && isRecord(reply.driver) ? text(reply.driver.firstName, 80) : '';
  const proof = reply.status === 'delivered' && isRecord(reply.epod) ? reply.epod : {};
  const reason = text(proof.reason, 60);
  const signer = proof.leftSafe ? '' : text(proof.signedBy, 120);
  return {
    ...(service ? { service_name: service } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(courier ? { courier_name: courier } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(proof.leftSafe ? { delivery_note: `Left safe: ${reason ? tuffnellsReason(reason) : 'In a safe place'}` } : {}),
  };
}

/** Whether a 404's message names the number asked for, whole. */
function namesNumber(message: string, number: string): boolean {
  const escaped = number.replace(/[-]/g, '\\-');
  return new RegExp(`(?:^|[^A-Z0-9-])${escaped}(?:[^A-Z0-9-]|$)`).test(message.toUpperCase());
}

/** The reply's JSON, after a browser check and a non-JSON answer are told apart from a reply. */
function readJson(body: string, httpStatus: number): unknown {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  try {
    return JSON.parse(body);
  } catch {
    if (httpStatus === 200) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
    throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: httpStatus });
  }
}

/** A refusal: a verification the function asks for, a refused key, a rejected request or a missing function. */
function refusal(reply: unknown, number: string, httpStatus: number): never {
  const message = isRecord(reply) ? text(reply.error, 500) || text(reply.message, 500) : '';
  const code = isRecord(reply) ? text(reply.code, 100) : '';
  if (VERIFICATION.test(`${code} ${message.toUpperCase().split(number).join(' ')}`)) {
    throw new ChallengeError(PROVIDER, `${PROVIDER} asked for a browser check`, { status: httpStatus });
  }
  if (httpStatus === 404 && isRecord(reply) && typeof reply.error === 'string') {
    // "We can't find a booked consignment TN…. Check the number on your confirmation."
    if (MISSING.test(reply.error) && namesNumber(reply.error, number)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`, { status: httpStatus });
  }
  if (httpStatus === 400) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`, { status: httpStatus });
  // 401 is the gateway refusing the page's key, as after a key rotation; a 404 without the function's
  // own message is a function that is gone. Neither says anything about the parcel.
  throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: httpStatus });
}

/**
 * The reply for one number, by its HTTP status: 200 the consignment, 404 an unknown number when its
 * message names that number, and anything else a refusal or an unavailable tracker.
 */
export function parseTuffnellsReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  const number = normalizeTuffnellsNumber(raw);
  const reply = readJson(body, httpStatus);
  if (httpStatus !== 200) refusal(reply, number, httpStatus);
  // The page reads nothing without a number and a status.
  if (!isRecord(reply) || typeof reply.trackingNumber !== 'string' || typeof reply.status !== 'string') {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid consignment`);
  }
  const answered = reply.trackingNumber.trim().toUpperCase();
  // A booking reference opens the consignment it booked, under that consignment's own number.
  const byReference = answered !== number && !TRACKING_NUMBER.test(number) && TRACKING_NUMBER.test(answered);
  if (answered !== number && !byReference) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const scans = reply.events ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  const partner = reply.status === 'cancelled' ? {} : deliveryPartner(reply.deliveryPartner);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const code = text(scan.status, 60);
    // The page names a scan by its status, then its own words, then its reason.
    const own = text(scan.description, 300);
    const named = code ? tuffnellsStatusName(code) ?? code : '';
    const reason = text(scan.reason, 60);
    const base = own || named;
    if (!base || scan.created_at === null || scan.created_at === undefined) continue;
    const description = reason ? `${base.replace(/[.\s]+$/u, '')}. ${tuffnellsReason(reason)}` : base;
    const time = instant(scan.created_at);
    const location = text(scan.location, 160);
    const key = JSON.stringify([time, code, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = code ? tuffnellsStage(code) : undefined;
    const worded = mapped ? null : classifyWording(description, 'in_transit');
    const staged = mapped ? { stage: mapped, source: 'carrier_map' } : worded && worded.source !== 'none' ? worded : null;
    events.push({ time, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) {
    throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the consignment without a scan`, { reason: 'listed',
      deliveryCarrier: partner.delivery_carrier, deliveryTrackingNumber: partner.delivery_tracking_number });
  }

  // Newest first; scans at the same instant keep the reply's order.
  events.sort((a, b) => (a.time! < b.time! ? 1 : a.time! > b.time! ? -1 : 0));
  const latest = events[0]!;
  const parcel = tuffnellsStage(reply.status);
  const lead = parcel ? undefined : leadingScan(events, statusMap);
  const stage = parcel ?? (lead?.stage as Stage | undefined);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: parcel ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    ...(SETTLED.has(reply.status) ? { expected_delivery: null } : estimate(reply)),
    ...(byReference ? { canonical_tracking_number: answered } : {}),
    ...partner,
    ...details(reply, events),
    events,
  };
}
