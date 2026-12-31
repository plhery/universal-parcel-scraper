
import { DateTime } from 'luxon';
import { accepted, readerLanguage, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { colissimoBarcodeParcelNumber } from '../../core/detection/colissimo.js';
import { dpdParcelNumber } from '../../core/detection/dpd.js';
import { s10CheckDigit } from '../../core/detection/s10CheckDigit.js';
import { CarrierError, InvalidInputError, NotFoundError, SchemaError, UpstreamHttpError } from '../../core/errors/index.js';
import { isFinalStage } from '../../core/result/final.js';
import type { CarrierEvent, CarrierResult, ImportCharges, PickupHours } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { daysAfterScan } from '../../core/result/waiting.js';
import { runSteps, type StepSpec } from '../../core/runner/index.js';
import { broughtToAddress } from '../../core/status/deliveredTo.js';
import type { Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { firstAttemptMs, isNetworkFailure } from '../../core/runner/networkRetry.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { explicitOffsetTime, firstOccurrence, isoTime } from '../../core/time/index.js';
import { workingDayAfter } from '../../core/time/workingDays.js';
import { clean, decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { EXPORTED_LETTER, LA_POSTE_COUNTRIES, partnerClock } from './clock.js';
import { pointHours } from './hours.js';
import { LA_POSTE_LANGUAGES, laPosteWorded } from './language.js';
import { eventStage, eventStatus, GROUP_STATUSES, RECEIPT_CONFIRMED_GROUP } from './status.js';

// Protocol provenance:
// - `suivi-unifie` is the keyless feed the public tracking page calls: one
//   array entry per requested number, each with a `returnCode`, a `shipment`
//   and its `event` list. It covers Colissimo, tracked mail, Chronopost and
//   Delivengo, which is why those carriers share this adapter.
// - The response is matched on `shipment.idShip`: a feed entry for another
//   number is refused rather than projected. A Smart Data number typed without
//   its optional check character comes back under the full fifteen characters.
// - A Colissimo asked under DPD's or SEUR's number is requested under La Poste's
//   own, which that number holds, and must name the number asked as its partner's.
// - `returnCode` 104 is the positive "unknown shipment"; any other non-zero
//   code is an inconclusive provider failure.
// - An HTTP 400 whose `response.returnCode` is 412 ("numéro non postal") is
//   La Poste refusing a number outside its formats, and 101 a number that fails
//   its check digit ("Clé de contrôle invalide"), so both are invalid input.
//   An international number of the U series (UA to UZ), whatever its country,
//   gets an HTTP 400 with `returnCode` 400 ("Le numéro que vous avez saisi
//   n'est pas valide"): La Poste does not track that series, so that is
//   invalid input too. Any other 400 stays an HTTP failure, since the same
//   code's technical message ("unable to fetch tracking data from SI") could
//   also come from a failure behind the feed.
// - Production HTTP 403s carried La Poste's "Site indisponible - Incident en
//   cours" page and immediately following checks succeeded, so a 403 is
//   retried up to three times inside the original deadline (see README.md).
// - A request that hangs would otherwise take the whole budget, so a network
//   failure or timeout is retried once too, and an attempt gets at most half
//   of what is left, and at most four seconds, while that retry remains: La
//   Poste answers within a second or two, a request still open after four has
//   hung, and a new one answers.
// - The tracking page links the point holding a parcel to La Poste's locator,
//   `localiser.laposte.fr/{idPoint}`, which redirects to the point's page. That
//   page carries the point's record, address and hours included, as JSON in
//   `Yext["profile"]`; `meta.id` repeats the point's id.
// - The feed gives an import's duties as one amount, La Poste's own fee included
//   (`customTax`), and says whether they are paid (`customPaid`). What they are
//   made of comes from the keyless call behind the page where they are paid,
//   `frais-droits-douane`, which answers while they are owed.
const TRACKING_API = 'https://www.laposte.fr/ssu/sun/back/suivi-unifie';
const TRACKING_PAGE = 'https://www.laposte.fr/outils/suivre-vos-envois';
const LOCATOR = 'https://localiser.laposte.fr';
const DUTIES_API = 'https://www.laposte.fr/d21/api/v1/customs';
const DUTIES_PAGE = 'https://www.laposte.fr/frais-droits-douane';
const TIMEZONE = 'Europe/Paris';
const DEFAULT_TIMEOUT_MS = 15_000;
/** How long a request may stay open before the network retry: one still open after this has hung. */
const HUNG_AFTER_MS = 4_000;
/** What the locator and the duties add to an answer: both reply within a fraction of a second. */
const EXTRA_TIMEOUT_MS = 3_000;
/** Points a tracker remembers: a waiting parcel is looked up again and again. */
const MAX_REMEMBERED_POINTS = 500;
/** How long a point's page serves: its address does not change, its hours can. */
const POINT_KEPT_MS = 12 * 3_600_000;
const MAX_RESPONSE_BYTES = 2_000_000;
const MAX_EVENTS_TO_RETURN = 100;
/** The provider's "unknown shipment" return code. */
const UNKNOWN_SHIPMENT_CODE = 104;
/** The return codes of an HTTP 400 for a number La Poste does not issue: its check digit is wrong, or it is outside La Poste's formats. */
const REFUSED_NUMBER_CODES = new Map([
  [101, 'La Poste rejects the check digit of this tracking number'],
  [412, 'La Poste does not issue this tracking number'],
]);
/** The return code of an HTTP 400 for a number of the U series, which La Poste does not track. */
const UNTRACKED_SERIES_CODE = 400;
/** An international number of the U series. */
const UNTRACKED_SERIES = /^U[A-Z]\d{9}[A-Z]{2}$/;

function number(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const parsed = typeof value === 'number' ? value : Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

/** The `response.returnCode` of a rejected request, or null. */
function rejectionCode(bytes: Uint8Array): number | null {
  try {
    const body: unknown = JSON.parse(decodeText(bytes));
    return isRecord(body) && isRecord(body.response) ? number(body.response.returnCode) : null;
  } catch {
    return null;
  }
}

function records(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function eventOrder(event: JsonObject): number {
  return number(event.order) ?? -1;
}

/**
 * Scans in France carry their Paris offset, so the provider's own string is
 * retained verbatim; only calendar-impossible values are dropped.
 */
function safeDate(value: unknown): string {
  const raw = clean(value, 64);
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ][0-9:+.Z-]+)?$/i.test(raw)) return '';
  return isoTime(raw, TIMEZONE) ? raw : '';
}

/**
 * The sender's announcement (group EXPANN, code DR1), which some senders date
 * by its day alone: La Poste then gives it midnight on Paris's clock, where the
 * others carry their time of day. It keeps that day rather than a midnight
 * nobody scanned.
 */
function announcedDay(group: string, code: string, time: string): string | null {
  if (group !== 'EXPANN' || code !== 'DR1' || !explicitOffsetTime(time)) return null;
  const paris = DateTime.fromISO(time, { setZone: true }).setZone(TIMEZONE);
  return paris.isValid && paris.toFormat('HH:mm:ss.SSS') === '00:00:00.000' ? paris.toISODate() : null;
}

/**
 * The first step of La Poste's progress bar, the taking in charge, as a scan: dated with its offset, worded "pris en
 * charge", after the sender's announcement and before the parcel's first scan on La Poste's platforms. Null otherwise.
 */
function takenInCharge(timeline: unknown, announced: CarrierEvent, platform: CarrierEvent): CarrierEvent | null {
  const step = records(timeline).find((candidate) => number(candidate.id) === 1 && candidate.status === true);
  const time = safeDate(step?.date);
  const description = clean(step?.shortLabel);
  if (!step || !explicitOffsetTime(time) || !/\bpris en charge\b/i.test(description) || !platform.time) return null;
  const at = DateTime.fromISO(time, { setZone: true });
  const before = DateTime.fromISO(platform.time, { setZone: true });
  const after = announced.time ? DateTime.fromISO(announced.time, { setZone: true })
    : firstOccurrence(DateTime.fromISO(announced.local_time ?? '', { zone: TIMEZONE }));
  if (!at.isValid || !before.isValid || !after.isValid || at >= before || at <= after) return null;
  const location = clean(step.country, 80);
  return { time, ...(location ? { location } : {}), description, stage: 'accepted' };
}

function expectedDate(value: unknown): string | null {
  const text = safeDate(value);
  return /^\d{4}-\d{2}-\d{2}/.exec(text)?.[0] ?? null;
}

/**
 * The day La Poste expects to deliver, with its slot when it gives one: `estimHourMin` and `estimHourMax` carry the times
 * of day under another date, and its page shows them beside the day.
 */
function expectedDelivery(shipment: JsonObject): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const day = expectedDate(shipment.estimDate);
  if (!day) return { expected_delivery: null };
  const [from, to] = [shipment.estimHourMin, shipment.estimHourMax].map((value) => {
    const time = safeDate(value);
    return explicitOffsetTime(time)
      ? isoTime(`${day}T${DateTime.fromISO(time, { setZone: true }).setZone(TIMEZONE).toFormat('HH:mm:ss')}`, TIMEZONE)?.iso : undefined;
  });
  return from && to && Date.parse(from) < Date.parse(to) ? { expected_delivery_from: from, expected_delivery: to } : { expected_delivery: day };
}

/**
 * The next round of a missed parcel, as its scan promises it: "Il sera mis en livraison demain (hors dimanche et jours
 * fériés)". The feed gives no newer `estimDate` then.
 */
function nextRound(scan: CarrierEvent | undefined): string | null {
  if (scan?.stage !== 'failed_attempt' || !/\bsera mis en livraison demain \(hors dimanche/.test(scan.description ?? '')) return null;
  const day = expectedDate(scan.time || scan.local_time);
  return day ? workingDayAfter(day, 'FR', { saturdays: true }) : null;
}

/**
 * How many of the newest scans are a parcel's way back to its sender: those after La Poste decided to return it (`RE1`),
 * once a scan shows the way taken: a parcel that had left France back there from abroad or on its way, or its sender
 * receiving it. La Poste can still deliver a parcel its own depot meant to return, and an import refused at its origin
 * can leave again, so the decision alone does not turn the scans after it.
 */
function returnScans(events: readonly CarrierEvent[]): number {
  const isDecision = (event: CarrierEvent) => /(?:^|\/)RE1$/.test(event.provider_code ?? '');
  const received = events.findIndex((event) => event.stage === 'returned');
  // The sender's receipt ends the way back that began with the first decision since the last round.
  let decision = -1;
  for (let index = received + 1; received >= 0 && index < events.length; index++) {
    if (isDecision(events[index]!)) decision = index;
    else if (decision >= 0 && /^(?:out_for_delivery|ready_for_pickup)$/.test(events[index]!.stage ?? '')) break;
  }
  // Oldest first: the scan in France, where the parcel set out, the decision abroad and the scan that brings it back.
  // An import passes through France before it reaches a country it was missent to.
  const setOut = countryCode([...events].reverse().find((event) => countryCode(event.location) !== '')?.location);
  let left = false;
  let decided = -1;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    const country = countryCode(event.location);
    const home = LA_POSTE_COUNTRIES.has(country);
    if (decided >= 0 && (home || (event.provider_code ?? '').startsWith('ACHORI'))) return Math.max(decided, decision);
    if (left && !home && country !== '' && isDecision(event)) decided = index;
    left ||= home && LA_POSTE_COUNTRIES.has(setOut);
  }
  return Math.max(0, decision);
}

/** The customs side of an import's charges: duty, import VAT and the overseas departments' dock dues. */
const CUSTOMS_FEES = new Set(['CUSTOMS_DUTY', 'IMPORTATION_VAT', 'OVERSEAS_DUTY']);
const euros = (value: unknown): number | undefined => (isRecord(value) && typeof value.value === 'number' && Number.isFinite(value.value)
  ? value.value : undefined);
const cents = (value: number): number => Math.round(value * 100) / 100;

type OwedDuties = Pick<CarrierResult, 'import_charges' | 'receiver_name' | 'receiver_address' | 'destination_country'>;

/** The parcel's recipient, their address and its country, as La Poste's payment page shows them beside the charges. */
function dutiesRecipient(payload: JsonObject): OwedDuties {
  const address = isRecord(payload.deliveryAddress) ? payload.deliveryAddress : {};
  const name = clean(address.name, 120);
  const street = [address.line1, address.line2, address.line3, address.line4].map((line) => clean(line, 120))
    .filter((line) => line && line !== name).join(', ');
  const town = [clean(address.postalCode, 16), clean(address.city, 80)].filter(Boolean).join(' ');
  const receiver = [street, town].filter(Boolean).join('\n');
  const country = countryCode(address.countryCode);
  return { ...(name ? { receiver_name: name } : {}), ...(receiver ? { receiver_address: receiver } : {}),
    ...(country ? { destination_country: country } : {}) };
}

/** La Poste's payment page, as the feed links it for this parcel (`customsURL`), or nothing. */
function paymentPage(link: unknown, requested: string): string | undefined {
  const page = URL.parse(clean(link, 500));
  if (!page || page.host !== 'www.laposte.fr' || !page.pathname.startsWith('/frais-droits-douane')
    || !sameShipment(page.searchParams.get('code'), requested)) return undefined;
  page.protocol = 'https:';
  return page.href;
}

/**
 * The charges still owed, as La Poste's payment page lists them: `managementFees` is its fee at the door and `onlinePayment`
 * what paying online takes off it. Nothing when they do not add up to its total.
 */
function owedCharges(payload: JsonObject, page: string | undefined): ImportCharges | undefined {
  const customs = records(payload.customsFees).filter((fee) => CUSTOMS_FEES.has(clean(fee.type, 40)))
    .reduce((sum, fee) => sum + (euros(fee.amount) ?? Number.NaN), 0);
  const fee = euros(payload.managementFees);
  const total = euros(payload.totalFees);
  const online = euros(payload.onlinePayment) ?? 0;
  if (fee === undefined || total === undefined || !(Math.abs(customs + fee + online - total) < 0.01)) return undefined;
  const payable = payload.customsPaymentEligibility === 'PAYMENT_ALLOWED';
  return { currency: 'EUR', customs: cents(customs), carrier_fee: cents(fee),
    ...(online < 0 && payable ? { carrier_fee_online: cents(fee + online) } : {}), paid: false, ...(page && payable ? { payment_url: page } : {}) };
}

/**
 * A provider `returnCode` that is not a success. Code 104 is a positive
 * not-found; anything else only proves the feed could not answer.
 */
export class LaPosteTrackingError extends CarrierError {
  readonly code: number | null;

  constructor(code: number | null) {
    super(
      code === UNKNOWN_SHIPMENT_CODE ? 'not_found' : 'indeterminate',
      'La Poste',
      code === UNKNOWN_SHIPMENT_CODE
        ? 'La Poste could not locate the shipment'
        : 'La Poste tracking is unavailable',
    );
    this.name = 'LaPosteTrackingError';
    this.code = code;
  }
}

/** The number as the feed knows it. A Colissimo label's whole barcode is asked as the parcel number it holds. */
export function normalizeLaPosteTrackingNumber(raw: string): string {
  const typed = raw.toLocaleUpperCase('en-US').replace(/[\s.-]/g, '');
  const value = colissimoBarcodeParcelNumber(typed) ?? typed;
  const domestic = /^[A-Z0-9]{2}\d{11}$/.test(value);
  const international = /^[A-Z]{2}\d{9}[A-Z]{2}$/.test(value);
  const numericMail = /^\d{14,15}$/.test(value);
  const numericWithLetter = /^\d{14}[A-Z]$/.test(value);
  if (!domestic && !international && !numericMail && !numericWithLetter) {
    throw new InvalidInputError('La Poste', 'La Poste tracking numbers must use a supported 13-, 14- or 15-character format');
  }
  return value;
}

/**
 * DPD's and SEUR's number on a Colissimo they deliver abroad: the depot La Poste's parcels for that country start
 * from, the product (59 for `CW` numbers, 68 for `CB`), then the eight digits of La Poste's own number.
 */
const COLISSIMO_ABROAD = /^11[57]\d(59|68)(\d{8})$/;

/** La Poste's own number for a Colissimo asked under its delivery carrier's, which the feed does not always know. */
function colissimoNumber(requested: string): string | null {
  const [, product, serial] = COLISSIMO_ABROAD.exec(requested) ?? [];
  return serial ? `${product === '59' ? 'CW' : 'CB'}${serial}${s10CheckDigit(serial)}FR` : null;
}

/** The number to ask La Poste about. */
function feedNumber(trackingNumber: string): string {
  const normalized = normalizeLaPosteTrackingNumber(trackingNumber);
  return colissimoNumber(normalized) ?? normalized;
}

/** Whether the feed's shipment is the requested number, to which it may add a Smart Data check character. */
function sameShipment(shipped: unknown, requested: string): boolean {
  const idShip = clean(shipped, 64).toLocaleUpperCase('en-US');
  if (idShip === requested) return true;
  return /^\d{14}$/.test(requested) && idShip.length === 15 && dpdParcelNumber(idShip) === requested;
}

/** A two-letter country, or nothing. */
function countryCode(value: unknown): string {
  const code = clean(value, 80).toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : '';
}

// A UPU item number and the country of the post that issued it.
const UPU_ITEM = /^[A-Z]{2}\d{9}([A-Z]{2})$/;

/**
 * `arrivalCountry` repeats `originCountry` on some international items, whatever
 * the route: inbound ones name their origin and some outbound ones name France.
 * Such a pair stands only while every scan stays in that country, and not for a
 * post's own item still in its country abroad, which names where it comes from:
 * an item Ukraine's post issued, scanned only in Ukraine on its way out, named
 * Ukraine both ways. Otherwise the country of a delivery scan is the destination.
 */
function destinationCountry(context: JsonObject, events: CarrierEvent[], latest: CarrierEvent | undefined, number: string): string {
  const arrival = countryCode(context.arrivalCountry);
  if (!arrival || arrival !== countryCode(context.originCountry)) return arrival;
  if (events.every((event) => !event.location || countryCode(event.location) === arrival)) {
    return arrival !== 'FR' && UPU_ITEM.exec(number)?.[1] === arrival ? '' : arrival;
  }
  return latest?.stage === 'delivered' ? countryCode(latest.location) : '';
}

export function laPosteTrackingUrl(trackingNumber: string): string {
  const url = new URL(TRACKING_PAGE);
  url.searchParams.set('code', feedNumber(trackingNumber));
  return url.toString();
}

export function laPosteTrackingApiUrl(trackingNumber: string): string {
  const url = new URL(`${TRACKING_API}/${encodeURIComponent(feedNumber(trackingNumber))}`);
  url.searchParams.set('lang', 'fr');
  return url.toString();
}

/** What a locator page says of a point: its street and town, a line each, and its hours when it gives them. */
interface LocatedPoint { address: string; hours: PickupHours | null }

/** The point a locator page describes, if it is the requested one. Its phone, services and coordinates are not read. */
function locatedPoint(html: string, id: string, readAt: Date): LocatedPoint | undefined {
  const marker = 'Yext["profile"] = ';
  const start = html.indexOf(marker);
  const end = start < 0 ? -1 : html.indexOf('; return Yext;', start);
  if (end < 0) return undefined;
  let profile: unknown;
  try {
    profile = JSON.parse(html.slice(start + marker.length, end));
  } catch {
    return undefined;
  }
  if (!isRecord(profile) || !isRecord(profile.meta) || clean(profile.meta.id, 40) !== id || !isRecord(profile.address)) return undefined;
  const street = clean(profile.address.line1, 120);
  const city = clean(profile.address.city, 80);
  if (!street || !city) return undefined;
  // The second line names the building or the shopping centre the point is in.
  const address = `${[street, clean(profile.address.line2, 120)].filter(Boolean).join(', ')}\n${[clean(profile.address.postalCode, 16), city].filter(Boolean).join(' ')}`;
  return { address, hours: pointHours(profile, readAt) };
}

export function parseLaPosteTrackingResponse(
  payload: unknown,
  trackingNumber: string,
): CarrierResult {
  return parseShipment(payload, trackingNumber).result;
}

/** A shop or locker of the Pickup network, in `removalPoint.type`; a post office is LP. */
const SHOP_OR_LOCKER = 'A2P';
// "Votre Colissimo vous attend dans votre point de retrait. Le délai de retrait est de 5 jours en consigne Pickup et
// 14 jours en relais commerçant (en jours calendaires)."
const NOTICE = /\bdélai de retrait est de (\d{1,2}) jours en consigne Pickup et (\d{1,2}) jours en relais commerçant\b/i;
const LOCKER = /\b(?:consigne|locker|casier)\b/i;

/** The last day to collect a parcel from the shop or locker `point`, by the notice among the newest scans that keep it there. */
function noticeDeadline(events: readonly CarrierEvent[], point: string): string | null {
  for (const event of events) {
    if (event.stage && event.stage !== 'ready_for_pickup') return null;
    const [, locker, shop] = NOTICE.exec(event.description ?? '') ?? [];
    if (shop) return daysAfterScan(event, Number(LOCKER.test(point) ? locker : shop));
  }
  return null;
}

/** `point` is the locator id of the pickup point the result names, else empty; `owed` says the import's duties are still to pay. */
function parseShipment(payload: unknown, trackingNumber: string): { result: CarrierResult; point: string; owed: boolean; page?: string } {
  const requested = normalizeLaPosteTrackingNumber(trackingNumber);
  const colissimo = colissimoNumber(requested);
  if (!Array.isArray(payload) || payload.length === 0) {
    throw new SchemaError('La Poste', 'La Poste returned an invalid tracking response');
  }

  const responses = payload.filter(isRecord);
  if (responses.length === 0) {
    throw new SchemaError('La Poste', 'La Poste returned an invalid tracking response');
  }
  const response = responses.find((candidate) => {
    const shipment = isRecord(candidate.shipment) ? candidate.shipment : {};
    return sameShipment(shipment.idShip, colissimo ?? requested);
  });
  if (!response) {
    const providerError = responses.find((candidate) => ![0, 200].includes(number(candidate.returnCode) ?? -1));
    if (providerError) {
      throw new LaPosteTrackingError(number(providerError.returnCode));
    }
    throw new SchemaError('La Poste', 'La Poste returned a different shipment');
  }

  const returnCode = number(response.returnCode);
  if (returnCode === null || ![0, 200].includes(returnCode)) {
    throw new LaPosteTrackingError(returnCode);
  }
  const shipment = isRecord(response.shipment) ? response.shipment : {};
  const context = isRecord(shipment.contextData) ? shipment.contextData : {};
  const partner = isRecord(context.partner) ? context.partner : {};
  // Another DPD parcel can have a number built the same way: the Colissimo is this one only when La Poste names the number asked.
  if (colissimo && clean(partner.reference, 64) !== requested) throw new NotFoundError('La Poste');
  // La Poste can list a scan twice at one instant under one code, worded for a parcel and for a Colissimo
  // ("Votre colis est…", "Votre Colissimo est…"): one scan, the first listed.
  const twins = new Set<string>();
  const rawEvents = records(shipment.event).filter((event) => {
    const key = JSON.stringify([clean(event.group, 40), clean(event.code, 40), safeDate(event.date), clean(event.country, 80),
      clean(event.label).replace(/^votre colissimo\b/i, 'Votre colis')]);
    if (twins.has(key)) return false;
    twins.add(key);
    return true;
  }).sort((left, right) => {
    const orderDifference = eventOrder(right) - eventOrder(left);
    if (orderDifference !== 0) return orderDifference;
    return safeDate(right.date).localeCompare(safeDate(left.date));
  });

  const product = clean(shipment.product, 40).toLocaleLowerCase('en-US');
  const kept = rawEvents.slice(0, MAX_EVENTS_TO_RETURN).filter((event) => clean(event.label) || safeDate(event.date));
  const events: CarrierEvent[] = kept.map((event) => {
    const description = clean(event.label);
    const group = clean(event.group, 40).toLocaleUpperCase('en-US');
    const code = clean(event.code, 40).toLocaleUpperCase('en-US');
    const time = safeDate(event.date);
    const location = clean(event.country, 80);
    const day = announcedDay(group, code, time);
    return {
      ...(day ? { local_time: day } : { time, ...partnerClock(time, countryCode(location), product, EXPORTED_LETTER.test(requested)) }),
      location,
      description: description || 'Tracking update',
      stage: eventStage(group, code, description),
      ...(group || code ? { provider_code: [group, code].filter(Boolean).join('/') } : {}),
    };
  });

  // A parcel La Poste first scans on its platforms after the sender's announcement, with nothing between them that
  // moved the parcel, has no scan taking it in charge (PC1). La Poste's progress bar can date that step, "pris en
  // charge", between the two: the step is then the acceptance and the platform's scan a step on the way. Without
  // such a date the parcel was handed over at the platform, and that scan is the acceptance.
  const oldestFirst = rawEvents.length === kept.length ? [...events].reverse() : [];
  const moved = oldestFirst.findIndex((event) => event.stage && event.stage !== 'registered');
  const firstMove = moved > 0 && oldestFirst.slice(0, moved).some((event) => event.stage === 'registered') ? oldestFirst[moved] : undefined;
  if (firstMove?.stage === 'in_transit' && /(?:^|\/)ET1$/.test(firstMove.provider_code ?? '')) {
    const announced = oldestFirst.slice(0, moved).filter((event) => event.stage === 'registered').at(-1)!;
    const taken = takenInCharge(shipment.timeline, announced, firstMove);
    if (taken) {
      const index = events.indexOf(firstMove) + 1;
      events.splice(index, 0, taken);
      kept.splice(index, 0, {});
      rawEvents.splice(index, 0, {});
    } else firstMove.stage = 'accepted';
  }
  // A sort at the departure platform (PC1) after a scan that moved the parcel or took it in charge is another pass
  // through that platform, not a step back: a parcel in transit since days was sorted there again each evening.
  let takenOn = false;
  for (const event of [...events].reverse()) {
    if (takenOn && event.stage === 'accepted' && /(?:^|\/)PC1$/.test(event.provider_code ?? '')) event.stage = 'in_transit';
    if (event.stage && event.stage !== 'registered') takenOn = true;
  }
  const goingBack = returnScans(events);
  for (const event of events.slice(0, goingBack)) if (event.stage) Object.assign(event, onReturnLeg(event.stage as Stage));
  // The receipt confirmed after the delivery, or after the sender has the parcel back, repeats that step days later.
  const confirms = (event: CarrierEvent) => event.provider_code?.split('/')[0] === RECEIPT_CONFIRMED_GROUP;
  events.forEach((event, index) => {
    const handedOver = confirms(event) ? events.slice(index + 1).find((older) => isFinalStage(older.stage) && !confirms(older)) : undefined;
    if (handedOver) Object.assign(event, { stage: handedOver.stage, stage_source: 'none' });
  });

  const timeline = records(shipment.timeline)
    .filter((step) => step.status === true)
    .sort((left, right) => (number(right.id) ?? -1) - (number(left.id) ?? -1));
  // A finished shipment, or one whose progress bar ends on a delivery, keeps
  // that state: a pre-advice La Poste files after it is paperwork, not a step
  // back to registered.
  const barDelivered = GROUP_STATUSES.get(clean(timeline[0]?.code, 40).toLocaleUpperCase('en-US')) === 'delivered';
  const finished = shipment.isFinal === true || barDelivered;
  // A platform's scan filed the night after the delivery is late too, while the bar still ends on that delivery.
  if (barDelivered) {
    for (const event of events.slice(0, Math.max(0, events.findIndex((event) => event.stage === 'delivered')))) {
      if (event.stage === 'in_transit' || event.stage === 'accepted') event.stage_source = 'none';
    }
  }
  const current = Math.max(0, events.findIndex((event) => event.stage_source !== 'none' && (!finished || event.stage !== 'registered')));
  const latestRaw = (current > 0 ? kept[current] : rawEvents[0]) ?? {};
  const latest = events[current];
  const currentState = isRecord(shipment.currentState) ? shipment.currentState : {};
  const fallbackLabel = clean(currentState.shortLabel) || clean(timeline[0]?.shortLabel);
  const latestLabel = latest?.description || fallbackLabel || clean(response.returnMessage);
  const latestGroup = clean(latestRaw.group, 40);
  const latestCode = clean(latestRaw.code, 40);
  const shipped = clean(shipment.idShip, 64).toLocaleUpperCase('en-US');
  const destination = destinationCountry(context, events, latest, shipped);
  // The merchant La Poste shows on the tracking page: under that key the feed can repeat the locker or shop the parcel goes to, or name La Poste itself.
  const merchant = clean(context.merchantName, 200);
  const removal = isRecord(context.removalPoint) ? context.removalPoint : {};
  const sender = merchant === clean(removal.name, 200) || /^la poste$/i.test(merchant) ? '' : merchant;
  // The delivery address, on the shipment or on the scan that states it.
  const recipient = isRecord(shipment.recipient) ? shipment.recipient : {};
  const receiverAddress = clean(recipient.address, 300)
    || rawEvents.map((event) => clean(event.recipientAddress, 300)).find(Boolean) || '';
  // The post office, locker or shop holding the parcel, or that it was collected from: its name, and its id
  // on La Poste's locator, which gives its address.
  const collected = latest?.stage === 'delivered' && !broughtToAddress(latest.description) && lastMovement(events.slice(current + 1)) === 'ready_for_pickup';
  const pickupPoint = (latest?.stage === 'ready_for_pickup' || collected) && clean(removal.type, 20) ? clean(removal.name, 200) : '';
  const point = clean(removal.idPoint, 40);
  // A post office's last day to collect: a midnight without a clock, which stays after the parcel left. A shop's or a
  // locker's comes without one, so its notice's days count.
  const deadline = latest?.stage === 'ready_for_pickup' ? expectedDate(removal.endDepositDate)
    ?? (clean(removal.type, 20) === SHOP_OR_LOCKER && pickupPoint ? noticeDeadline(events, pickupPoint) : null) : null;
  // A Chronopost item names Chronopost, whose own tracking holds the scans after
  // export and the partner references this feed can omit. Its number there is
  // the feed's identity, which only differs from the input by a check character.
  const chronopost = clean(shipment.product, 40).toLocaleLowerCase('en-US') === 'chronopost';
  const deliveryCarrier = chronopost ? 'chronopost' : carrierIdFromPartner(clean(partner.name, 80), clean(partner.url, 2048));
  const deliveryNumber = !chronopost ? clean(partner.reference, 64).toUpperCase() : shipped !== requested ? shipped : '';
  const undelivered = shipment.isFinal !== true && latest?.stage !== 'delivered';
  // La Poste stops dating a parcel it still has once that day no longer holds, as after its recipient chose a post
  // point or while the parcel waits there: an undelivered answer without a date takes back the one it gave. A parcel
  // another carrier delivers keeps that carrier's day.
  // An estimate on a waiting parcel's last day to collect is that day, not a delivery's.
  const depositEnd = deadline !== null && expectedDate(shipment.estimDate) === deadline;
  const withdrawn = undelivered && events.length > 0 && !deliveryCarrier
    && (depositEnd || shipment.estimDate === undefined || shipment.estimDate === null || shipment.estimDate === '');
  // The feed gives an import's charges as one amount, La Poste's fee included, so only their payment is read here.
  const charged = (number(context.customTax) ?? 0) > 0;
  const promised = undelivered ? nextRound(latest) : null;
  const tomorrow = promised && (expectedDate(shipment.estimDate) ?? '') < promised ? promised : null;
  const result: CarrierResult = {
    status: goingBack > current ? 'exception' : eventStatus(latestGroup, latestCode, latestLabel, events.length > 0),
    // The status vocabulary has no pickup or customs value; without the stage
    // the sync would re-read the sentence and fall back to "out for delivery".
    ...(latest?.stage ? { current_stage: latest.stage } : {}),
    last_status_text: latestLabel || 'Tracking information received',
    last_update: events[0]?.time || (events[0]?.local_time ? null : safeDate(timeline[0]?.date) || null),
    ...(!events[0]?.time && events[0]?.local_time ? { last_update_local: events[0].local_time } : {}),
    // A delivered item can stay non-final with its delivery time as the estimate.
    ...(tomorrow ? { expected_delivery: tomorrow } : undelivered && !depositEnd ? expectedDelivery(shipment) : { expected_delivery: null }),
    ...(withdrawn && !tomorrow ? { expected_delivery_withdrawn: true as const } : {}),
    ...(latest?.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(receiverAddress ? { receiver_address: receiverAddress } : {}),
    ...(pickupPoint ? { pickup_point: pickupPoint } : {}),
    ...(deadline ? { pickup_deadline: deadline } : {}),
    ...(charged && context.customPaid === true ? { import_charges: { currency: 'EUR', paid: true } } : {}),
    ...(shipped !== requested ? { canonical_tracking_number: shipped } : {}),
    timezone: TIMEZONE,
    ...(destination ? { destination_country: destination } : {}),
    ...(deliveryCarrier ? {
      delivery_carrier: deliveryCarrier,
      ...(/^[A-Z0-9]{4,40}$/.test(deliveryNumber) ? { delivery_tracking_number: deliveryNumber } : {}),
    } : {}),
    events,
  };
  return {
    result, point: pickupPoint && /^[A-Za-z0-9]{1,20}$/.test(point) ? point : '',
    owed: charged && context.customPaid === false && undelivered,
    page: isRecord(shipment.servicesManager) ? paymentPage(shipment.servicesManager.customsURL, requested) : undefined,
  };
}

export interface LaPosteTrackerOptions {
  timeoutMs?: number;
  fetcher?: typeof fetch;
  recorder?: StepRecorder;
  userAgent?: string;
}

export class LaPosteTracker {
  readonly timeoutMs: number;
  private readonly fetcher?: typeof fetch;
  private readonly recorder?: StepRecorder;
  private readonly userAgent: string;
  /** The locator's page for a point is large, so one read serves for half a day. */
  private readonly points = new Map<string, LocatedPoint & { until: number }>();

  constructor(options: LaPosteTrackerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new TypeError('La Poste timeout must be positive');
    }
    this.fetcher = options.fetcher;
    this.recorder = options.recorder;
    this.userAgent = userAgentOf(options.userAgent);
  }

  async fetch(trackingNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const normalized = normalizeLaPosteTrackingNumber(trackingNumber);
    const budgetMs = context.budgetMs ?? this.timeoutMs;
    const deadline = performance.now() + budgetMs;
    const request = async (timeoutMs: number, signal: AbortSignal): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(laPosteTrackingApiUrl(normalized), {
        signal,
        headers: {
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'fr-FR,fr;q=0.9',
          Referer: laPosteTrackingUrl(normalized),
          'User-Agent': this.userAgent,
        },
      }, {
        provider: 'La Poste tracking',
        timeoutMs: Math.max(1, Math.floor(Math.min(this.timeoutMs, timeoutMs))),
        maxBytes: MAX_RESPONSE_BYTES,
        fetcher: this.fetcher,
        allowHttpStatuses: [400],
      });
      if (response.status === 400) {
        const code = rejectionCode(bytes) ?? -1;
        const refusal = REFUSED_NUMBER_CODES.get(code) ?? (code === UNTRACKED_SERIES_CODE && UNTRACKED_SERIES.test(normalized)
          ? 'La Poste does not track numbers of the U series' : undefined);
        if (refusal) throw new InvalidInputError('La Poste', refusal, { reason: 'wrong_number' });
        throw new UpstreamHttpError('La Poste tracking', 400);
      }
      const { result, point, owed, page } = parseShipment(parseJsonBytes(bytes, 'La Poste'), normalized);
      // The feed names the point without its address, which the locator adds, and an import's duties
      // without what they are made of, which the page where they are paid lists.
      const left = deadline - performance.now();
      const [located, duties] = await Promise.all([
        point ? this.locatedPoint(point, signal, left) : undefined,
        owed ? this.owedDuties(normalized, page, signal, left) : undefined,
      ]);
      if (located) {
        result.pickup_point = `${result.pickup_point}\n${located.address}`;
        if (located.hours && result.current_stage === 'ready_for_pickup') result.pickup_hours = located.hours;
      }
      // The feed names an import's destination, unless it repeats the country the parcel came from.
      return { ...result, ...duties, ...(result.destination_country ? { destination_country: result.destination_country } : {}) };
    };
    // La Poste's edge answers single lookups with an HTTP 403 "Site indisponible
    // - Incident en cours" page while another parcel, or the same one a moment
    // later, is answered normally. It is a hiccup of that one request, not
    // maintenance, so the page is retried like any other 403: three immediate
    // retries sharing the original deadline. A real incident still fails every
    // attempt within seconds and reaches the router. A request that fails to
    // reach La Poste, or hangs until its timeout, gets one retry as well. Until
    // that retry is spent, an attempt gets at most half of what is left and at
    // most HUNG_AFTER_MS, so a hang leaves it time. Do not retry other HTTP or parsing failures, nor a
    // not-found. Once the deadline is spent the retry is refused, so the caller
    // still sees the provider's own rejection rather than a budget error.
    let networkRetried = false;
    const beforeNetworkRetry = (remainingMs: number): number => Math.min(firstAttemptMs(remainingMs), HUNG_AFTER_MS);
    const retriable = (error: unknown): boolean => deadline - performance.now() >= 1
      && ((error instanceof UpstreamHttpError && error.status === 403) || (!networkRetried && isNetworkFailure(error)));
    const retry: StepSpec<CarrierResult> = {
      id: 'retry',
      recovers: retriable,
      run: ({ remainingMs, signal, previousError }) => {
        if (isNetworkFailure(previousError)) networkRetried = true;
        return request(networkRetried ? remainingMs : beforeNetworkRetry(remainingMs), signal);
      },
    };
    return await runSteps<CarrierResult>({
      carrier: 'la-poste', budgetMs, signal: context.signal, recorder: this.recorder,
    }, [
      { id: 'direct', run: ({ remainingMs, signal }) => request(beforeNetworkRetry(remainingMs), signal) },
      retry,
      { ...retry },
      { ...retry },
    ]);
  }

  /**
   * The point's street, town and hours, or nothing: the parcel is found, and its pickup point keeps
   * its name without them. The request gets at most half of what is left, so the result still has
   * time to return. When it fails, the page read before serves on: its hours say when they were read.
   */
  private async locatedPoint(id: string, signal: AbortSignal, remainingMs: number): Promise<LocatedPoint | undefined> {
    const known = this.points.get(id);
    if (known && known.until > Date.now()) return known;
    const timeoutMs = Math.floor(Math.min(EXTRA_TIMEOUT_MS, remainingMs / 2));
    if (timeoutMs < 1) return known;
    try {
      const { bytes } = await fetchBounded(`${LOCATOR}/${encodeURIComponent(id)}`, {
        signal,
        headers: { Accept: 'text/html', 'Accept-Language': 'fr-FR,fr;q=0.9', 'User-Agent': this.userAgent },
      }, {
        provider: 'La Poste locator',
        timeoutMs,
        maxBytes: MAX_RESPONSE_BYTES,
        // The point's id redirects to its page, named after its town.
        redirect: 'follow',
        fetcher: this.fetcher,
      });
      const located = locatedPoint(decodeText(bytes), id, new Date());
      if (!located) return known;
      this.points.delete(id);
      if (this.points.size >= MAX_REMEMBERED_POINTS) this.points.delete(this.points.keys().next().value!);
      this.points.set(id, { ...located, until: Date.now() + POINT_KEPT_MS });
      return located;
    } catch {
      signal.throwIfAborted();
      return known;
    }
  }

  /** The import charges the recipient still owes and who they are, or nothing: the parcel is found without them. */
  private async owedDuties(trackingNumber: string, page: string | undefined, signal: AbortSignal, remainingMs: number): Promise<OwedDuties | undefined> {
    const timeoutMs = Math.floor(Math.min(EXTRA_TIMEOUT_MS, remainingMs / 2));
    if (timeoutMs < 1) return undefined;
    try {
      const { bytes } = await fetchBounded(`${DUTIES_API}/${encodeURIComponent(trackingNumber)}?trackingNumber=${encodeURIComponent(trackingNumber)}`, {
        signal,
        headers: { Accept: 'application/json', 'Accept-Language': 'fr-FR,fr;q=0.9', Referer: DUTIES_PAGE, 'User-Agent': this.userAgent },
      }, { provider: 'La Poste duties', timeoutMs, maxBytes: MAX_RESPONSE_BYTES, fetcher: this.fetcher });
      const payload = parseJsonBytes(bytes, 'La Poste duties');
      if (!isRecord(payload) || !sameShipment(payload.trackingNumber, trackingNumber)) return undefined;
      const charges = owedCharges(payload, page);
      return { ...dutiesRecipient(payload), ...(charges ? { import_charges: charges } : {}) };
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LaPosteTracker({
    fetcher: environment.fetcher,
    recorder: environment.recorder,
    userAgent: environment.userAgent,
  });
  return {
    id: 'la-poste', plannedScans: true,
    // One keyless request, then up to three immediate retries of the same
    // request after a transient HTTP 403, and one after a network failure or
    // timeout, inside the original deadline.
    steps: ['direct', 'retry'],
    // Asked in French, which the map reads; each scan is worded for an English or German reader from La Poste's own sentences (`laPosteWorded`).
    track: async (input, context) => laPosteWorded(await tracker.fetch(input.number, context), readerLanguage(input, LA_POSTE_LANGUAGES)),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeLaPosteTrackingNumber(number))),
  };
};
