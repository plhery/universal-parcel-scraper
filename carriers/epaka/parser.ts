/**
 * epaka.pl's tracking page and its public tracking API.
 *
 * The page, `/sledzenie-przesylek/<number>`, is rendered on the server and answers epaka's order numbers (eight
 * digits) and the couriers' waybills: a form that repeats the number, with the courier's key in its action, the
 * courier's waybill (`#letterNumber`), and a table of scans, newest first, each with a date, a time, the courier's
 * wording and, for some, the depot. A number it does not know gets the form and the notice "Nie udało się odnaleźć
 * przesyłki o podanym numerze", "the parcel could not be found". After some lookups from one address the form comes
 * back with a reCAPTCHA instead of an answer.
 *
 * The API (documented at api.epaka.pl, without sign-in for this call) answers `GET /v1/tracking?labelNumber=` for a
 * waybill: the scans (`traces`, each with a `date`, a `code` and the text `status`) and the courier (`courier`:
 * epaka's courier id, name and logo). A waybill it does not hold gets HTTP 404 with "Nie znaleziono trackingu.",
 * "tracking not found", which it also answers for DHL waybills the page shows with their scans; a missing number gets
 * HTTP 400 with an error on `labelNumber`.
 */
import { load } from '../../core/transport/html.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { epakaStage, statusMap } from './status.js';

export const CARRIER = 'epaka';
export const PROVIDER = 'epaka.pl';
// An API reply is a few kilobytes, the page about a hundred.
export const EPAKA_MAX_BYTES = 256 * 1024;
export const EPAKA_PAGE_MAX_BYTES = 1024 * 1024;
const MAX_EVENTS = 300;
// The couriers' waybills epaka books: 6 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// epaka's own order number, as its tracking page tells it from a waybill.
const ORDER_NUMBER = /^\d{8}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|challenge-platform/i;
const NOT_FOUND = /nie\s+znaleziono\s+trackingu/i;
const FORM = 'formularz-monitoring';
// "You must confirm that you are not a robot": the page's reCAPTCHA, after some lookups from one address.
const ROBOT_CHECK = /nie\s+jesteś\s+robotem/iu;
const UNKNOWN_NUMBER = /nie\s+udało\s+się\s+odnaleźć\s+przesyłki/iu;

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

/**
 * The same couriers by the key the page's form gives them. A courier the catalog does not follow and epaka's own
 * services are not listed.
 */
const COURIER_KEYS: ReadonlyMap<string, string> = new Map([
  ['ambro', 'ambro-express'],
  ['dhl', 'dhl-ecommerce-pl'],
  ['dhl-express', 'dhl-express'],
  ['dpd', 'dpd-pl'],
  ['fedex', 'fedex'], ['fedex-lotniczy', 'fedex'],
  ['geis', 'geis-pl'],
  ['gls', 'gls-pl'],
  ['inpost-int', 'inpost'], ['inpost-kurier', 'inpost'], ['inpost-paczkomaty', 'inpost'],
  ['meest', 'meest'],
  ['orlen-paczka', 'orlen-paczka'],
  ['paczka48', 'poczta-polska'], ['pocztex24', 'poczta-polska'],
  ['ups', 'ups'],
]);

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** An order number or a waybill, upper case and without spaces, as epaka's tracking page sends it. */
export function normalizeEpakaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters, digits and hyphens`);
  return number;
}

/** Whether a number has the shape of epaka's own order numbers, which only the page looks up. */
export const isEpakaOrderNumber = (number: string): boolean => ORDER_NUMBER.test(number);

/** Whether a body is Cloudflare's browser check rather than epaka's reply. */
export const isEpakaChallenge = (body: string): boolean => CHALLENGE.test(body.slice(0, 64_000));

/**
 * A scan's time, checked as a real date and time: a wall clock, or an instant when it is in UTC. The API writes
 * Warsaw's offset after every scan's time, those abroad included, where the page shows the same digits: that offset
 * is not the scan's.
 */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || minute > 59) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  return match[7] === 'Z' ? { time: new Date(`${wall}Z`).toISOString() } : { local_time: wall };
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

/** Adds one scan, once, staged by its wording; a row without wording says nothing. */
function addScan(events: CarrierEvent[], date: unknown, description: string, extra: { location?: string; provider_code?: string }): void {
  if (!description) return;
  const when = readClock(date);
  if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  const staged = epakaStage(description);
  const event: CarrierEvent = { ...when, description, ...(extra.location ? { location: extra.location } : {}),
    ...(extra.provider_code ? { provider_code: extra.provider_code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
  const key = JSON.stringify(event);
  if (!events.some((known) => JSON.stringify(known) === key)) events.push(event);
}

/** The result of the scans, newest first, or the error for a shipment without one. */
function shipment(events: CarrierEvent[], handoff: Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'>): CarrierResult {
  if (!events.length) {
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed',
      ...(handoff.delivery_carrier ? { deliveryCarrier: handoff.delivery_carrier } : {}),
      ...(handoff.delivery_tracking_number ? { deliveryTrackingNumber: handoff.delivery_tracking_number } : {}) });
  }
  // Scans at the same time keep the reply's order.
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
    ...handoff,
  };
}

/** A depot's name, which the page writes twice in a row for some couriers: "SOFIA SOFIA". */
function depot(value: string): string {
  const words = value.split(' ');
  const half = words.length / 2;
  return Number.isInteger(half) && words.slice(0, half).join(' ') === words.slice(half).join(' ') ? words.slice(0, half).join(' ') : value;
}

/**
 * The tracking page's answer for an order number or a waybill: the scans with their depots, the courier and its
 * waybill. The form must repeat the number asked, so another shipment's page is refused.
 */
export function parseEpakaPage(body: string, raw: string): CarrierResult {
  const number = normalizeEpakaNumber(raw);
  if (isEpakaChallenge(body) && !body.includes(FORM)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const $ = load(body);
  const form = $(`form#${FORM}`).first();
  const asked = form.find('input[name="data[Zamowienie][numer_przesylki]"]').attr('value');
  if (!form.length || asked === undefined) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tracking form`);
  if (clean(asked, 80).toUpperCase().replace(/\s+/gu, '') !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  const container = $('#trackingContainer').first();
  if (!container.length) {
    const notice = clean($('#flashMessage').text(), 400);
    if (UNKNOWN_NUMBER.test(notice)) throw new NotFoundError(PROVIDER);
    if (ROBOT_CHECK.test(notice) || form.find('.g-recaptcha').length) throw new ChallengeError(PROVIDER, `${PROVIDER} asked for its CAPTCHA`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without an answer`);
  }

  const key = /^\/sledzenie-przesylek\/([a-z0-9-]+)\/?$/.exec(form.attr('action') ?? '')?.[1] ?? '';
  const partner = COURIER_KEYS.get(key);
  const waybill = clean(container.find('#letterNumber').first().text(), 60).toUpperCase().replace(/\s+/gu, '');
  const events: CarrierEvent[] = [];
  const rows = container.find('.tracking-page-result tbody tr').toArray();
  if (rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many scans`);
  for (const row of rows) {
    const cells = $(row).find('td').toArray().map((cell) => clean($(cell).text(), 300));
    if (cells.length < 3) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const [date, time, description, terminal = ''] = cells as [string, string, string, string?];
    addScan(events, `${date} ${time}`, description, { location: depot(terminal) });
  }
  return shipment(events, partner ? { delivery_carrier: partner,
    ...(NUMBER.test(waybill) && waybill !== number ? { delivery_tracking_number: waybill } : {}) } : {});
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
 * The API's answer for one waybill, by its HTTP status: 200 with the scans and the courier that carries the parcel,
 * whose number is the waybill asked; 404 a waybill the API does not hold, which proves nothing; 400 one it refuses.
 */
export function parseEpakaReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  normalizeEpakaNumber(raw);
  if (isEpakaChallenge(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (httpStatus === 404) {
    // Only the API's own message tells a waybill it does not hold from a route that moved.
    if (!NOT_FOUND.test(body.slice(0, 2_000))) throw new TransportError(PROVIDER, `${PROVIDER} tracking API is unavailable`, { status: 404 });
    const reply = json(body);
    if (!isRecord(reply) || !NOT_FOUND.test(text(reply.message, 200))) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid not-found reply`);
    // The call misses waybills the page shows, DHL's for one, and does not look up order numbers.
    throw new IndeterminateError(PROVIDER, `${PROVIDER} does not hold the waybill in its tracking API`);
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

  const events: CarrierEvent[] = [];
  for (const trace of traces) {
    if (!isRecord(trace)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    addScan(events, trace.date, text(trace.status, 300), { provider_code: text(trace.code, 40) });
  }
  // The waybill asked is the courier's own number, so the courier follows it under that number.
  return shipment(events, partner ? { delivery_carrier: partner } : {});
}
