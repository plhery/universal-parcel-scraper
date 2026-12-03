/**
 * epaka.pl's tracking API. Its public REST API (documented at api.epaka.pl, without sign-in for this call) answers
 * `GET /v1/tracking?labelNumber=` with the courier statuses of a waybill booked through epaka: the scans (`traces`,
 * each with a `date`, a `code` and the status text `status`) and the courier that carries the parcel (`courier`:
 * epaka's courier id, name and logo). A waybill it does not hold gets HTTP 404 with the message
 * "Nie znaleziono trackingu.", "tracking not found"; a missing number gets HTTP 400 with an error on `labelNumber`.
 *
 * epaka's tracking page also finds an order by epaka's own number, eight digits, which this call is not documented
 * to take. A time without an offset is a wall clock.
 */
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const CARRIER = 'epaka';
export const PROVIDER = 'epaka.pl';
// A waybill's reply is a few kilobytes.
export const EPAKA_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// The couriers' waybills epaka books: 6 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// epaka's own order number, as its tracking page tells it from a waybill.
const ORDER_NUMBER = /^\d{8}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|challenge-platform/i;
const NOT_FOUND = /nie\s+znaleziono\s+trackingu/i;

/**
 * The couriers epaka books, by the ids of its public courier list (`/v1/couriers`), and the catalog carrier whose
 * tracker follows their waybills. epaka's own economy and drop-off services have no other tracker, and an id the
 * list may add is read by the courier's name.
 */
const COURIERS: ReadonlyMap<number, string> = new Map([
  [1, 'dpd-pl'], [20, 'dpd-pl'],
  [2, 'geis-pl'],
  [3, 'ups'], [30, 'ups'], [31, 'ups'],
  [4, 'gls-pl'], [50, 'gls-pl'],
  [5, 'fedex'], [10, 'fedex'], [15, 'fedex'], [45, 'fedex'], [46, 'fedex'],
  [6, 'inpost'], [12, 'inpost'],
  [8, 'dhl-ecommerce-pl'], [22, 'dhl-ecommerce-pl'],
  [11, 'orlen-paczka'],
  [14, 'meest'],
  [17, 'poczta-polska'], [18, 'poczta-polska'], [55, 'poczta-polska'],
  [21, 'ambro-express'],
  [23, 'dhl-express'],
  [53, 'nova-poshta'],
  [56, 'hellmann'],
  [59, 'dhl-freight'],
  [60, 'geodis'],
  [62, 'rohlig-suus'],
]);
const OWN_SERVICES: ReadonlySet<number> = new Set([25, 63]);

/** epaka relays each courier's own wording and codes: the shared rules stage the wording. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** A waybill, upper case and without spaces, as epaka's tracking page sends it. */
export function normalizeEpakaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 6 to 40 letters, digits and hyphens`);
  return number;
}

/** Whether a body is Cloudflare's browser check rather than the API's reply. */
export const isEpakaChallenge = (body: string): boolean => CHALLENGE.test(body.slice(0, 64_000));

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

/** The catalog carrier of the courier epaka names, by its courier id, else by a name that names one carrier. */
function courierOf(courier: unknown): string | undefined {
  if (courier === null || courier === undefined) return undefined;
  if (!isRecord(courier)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid courier`);
  const id = typeof courier.id === 'number' ? courier.id : typeof courier.id === 'string' && /^\d{1,6}$/.test(courier.id) ? Number(courier.id) : NaN;
  if (OWN_SERVICES.has(id)) return undefined;
  const partner = COURIERS.get(id) ?? carrierIdFromName(text(courier.name, 80));
  return partner && partner !== CARRIER ? partner : undefined;
}

/** The parsed reply body, or a schema error. */
function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/**
 * The API's answer for one waybill, by its HTTP status: 200 with the scans, newest first and staged by their
 * wording, and the courier that carries the parcel, whose number is the waybill asked; 404 a waybill epaka does not
 * hold; 400 a waybill it refuses.
 */
export function parseEpakaReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  const number = normalizeEpakaNumber(raw);
  if (isEpakaChallenge(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (httpStatus === 404) {
    // Only the API's own message tells a waybill it does not hold from a route that moved.
    if (!NOT_FOUND.test(body.slice(0, 2_000))) throw new TransportError(PROVIDER, `${PROVIDER} tracking API is unavailable`, { status: 404 });
    const reply = json(body);
    if (!isRecord(reply) || !NOT_FOUND.test(text(reply.message, 200))) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid not-found reply`);
    // The call looks up waybills: an epaka order number it does not find may still be an order.
    if (ORDER_NUMBER.test(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} does not look up its order numbers by this call`);
    throw new NotFoundError(PROVIDER);
  }
  if (httpStatus === 400) {
    const reply = json(body);
    const errors = isRecord(reply) && Array.isArray(reply.errors) ? reply.errors : [];
    if (errors.some((error) => isRecord(error) && error.field === 'labelNumber')) throw new InvalidInputError(PROVIDER, `${PROVIDER} refused the waybill`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  if (httpStatus !== 200) throw new SchemaError(PROVIDER, `${PROVIDER} returned HTTP ${httpStatus}`);
  const reply = json(body);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const traces = reply.traces ?? [];
  if (!Array.isArray(traces) || traces.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  const partner = courierOf(reply.courier);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const trace of traces) {
    if (!isRecord(trace)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(trace.status, 300);
    if (!description) continue;
    const when = readClock(trace.date);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const code = text(trace.code, 40);
    const key = JSON.stringify([when, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(code ? { provider_code: code } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed', ...(partner ? { deliveryCarrier: partner } : {}) });

  // Newest first; scans at the same time keep the reply's order.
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
    events,
    // The waybill asked is the courier's own number, so the courier follows it under that number.
    ...(partner ? { delivery_carrier: partner } : {}),
  };
}
