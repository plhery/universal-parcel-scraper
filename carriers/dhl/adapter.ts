/**
 * DHL Paket and tracked mail, through the public recipient endpoint behind
 * www.dhl.de (`/int-verfolgen/data`).
 *
 * The lookup establishes a cookie and CSRF session on `/config`, then reads
 * `/search` with the same `verfolgen-CSRF-token` and `verfolgen-wg` headers
 * DHL's own recipient page sends. Cookies stay in memory. A rejected or
 * expired session, and an interrupted read, get one fresh HTTP session inside
 * the `direct` step; only then does the `trawl` step ask the private browser
 * service for a solved session, whose cookies and user agent seed a new HTTP
 * session. Rate limits and server errors stay errors: they are never routed
 * through a browser.
 *
 * A record that asks for the recipient's postcode gets it, when the caller gave
 * one, through the `/shipment` POST DHL's page sends.
 *
 * DHL's business API credentials are not needed for this public flow.
 */

import makeFetchCookie from 'fetch-cookie';
import { DateTime } from 'luxon';
import { Cookie, CookieJar } from 'tough-cookie';
import {
  lookupBudget, readerLanguage, recognizeFromLookup,
  type AdapterFactory, type LookupBudget, type Recognition, type TrackingContext,
} from '../../core/adapter/index.js';
import {
  ChallengeError, IndeterminateError, InputRequiredError, InvalidInputError, RateLimitedError, SchemaError,
  type CarrierErrorOptions,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { carrierIdFromPartnerLinks } from '../../core/catalog/hints.js';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { hasGs1CheckDigit } from '../../core/detection/numericChecksums.js';
import { ruleFits } from '../../core/detection/rules.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { DELIVERY_POSTCODE, deliveryPostcodeText } from '../../core/catalog/postcode.js';
import { runSteps, singleFlight, takeTurn } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { countryCode, explicitOffsetTime, firstOccurrence, isoTime } from '../../core/time/index.js';
import { workingDayAfter } from '../../core/time/workingDays.js';
import {
  clean as cleanText, fetchBounded, parseJsonBytes, type TrawlClient, UpstreamHttpError, UpstreamNetworkError,
} from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { withoutPartnerLink } from './identity.js';
import {
  agreedSlot, announcesRound, atOriginCentre, BOOKED_OPTION, bookedDay, goesBack, keepsStage, letterRoundDay, movedParcel, nextDayRound, preAdvice,
  RECIPIENT_ORDER, returnTrip, stageForText, statusForStage, stoppedAbroad, storageEnded,
} from './status.js';

const PROVIDER = 'DHL';
const TIMEZONE = 'Europe/Berlin';
const ORIGIN = 'https://www.dhl.de';
const DATA_PATH = '/int-verfolgen/data';
const CONFIG_URL = `${ORIGIN}${DATA_PATH}/config?domain=de&language=en`;
const TRACKING_PAGE = `${ORIGIN}/en/privatkunden/dhl-sendungsverfolgung.html`;
// Where DHL's page sends the recipient's postcode for a record that asks for it. Its answer
// stays in English, the language its refusal of a wrong postcode is read in.
const SHIPMENT_URL = `${ORIGIN}${DATA_PATH}/shipment?language=en`;
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const MAX_BYTES = 2_000_000;

/** The languages DHL words its scans in; it answers any other in German. */
type DHLLanguage = 'de' | 'en';

/**
 * DHL status wording occasionally carries markup. Tags are dropped without a
 * separator, as this adapter has always done, before the shared cleaner
 * collapses whitespace and caps the length.
 */
function clean(value: unknown, limit = 500): string {
  return typeof value === 'string' ? cleanText(value.replace(/<[^>]*>/g, ''), limit) : '';
}

/**
 * An SSCC typed without its `00` application identifier, under the GS1 company prefixes the
 * catalog gives DHL Paket for the whole SSCC. It is the same SSCC, so DHL is asked for the whole
 * one and its answer is bound to it. A prefix the catalog leaves to another company, such as a
 * wholesaler's, is asked as typed.
 */
const BARE_SSCC = /^34043\d{13}$/;
const dhlSscc = (value: string): boolean => BARE_SSCC.test(value) && hasGs1CheckDigit(value)
  && CARRIER_DEFINITIONS.dhl.detectionRules.some((rule) => ruleFits(rule, `00${value}`, `00${value}`));

export function normalizeDHLTrackingNumber(raw: string): string {
  const value = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (!/^[A-Z0-9]{5,40}$/.test(value)) throw new InvalidInputError(PROVIDER, 'DHL tracking number is invalid');
  return dhlSscc(value) ? `00${value}` : value;
}

export function dhlTrackingUrl(number: string): string {
  const url = new URL(TRACKING_PAGE);
  url.searchParams.set('piececode', normalizeDHLTrackingNumber(number));
  return url.toString();
}

/**
 * DHL timestamps carry their own offset, and are kept verbatim rather than
 * normalized, so `core/time` is used to validate them in the German zone only.
 */
function date(value: unknown): string {
  const raw = clean(value, 64);
  if (!/^\d{4}-\d{2}-\d{2}(?:T[\d:.+-]+Z?)?$/.test(raw)) return '';
  return isoTime(raw, TIMEZONE) ? raw : '';
}

/**
 * DHL's delivery window, `zustellzeitfensterVon` to `zustellzeitfensterBis`, kept as
 * DHL states it when both ends carry an offset, in order, on one German day.
 * Otherwise it is the calendar day of either end, or the days from one end to
 * the other when they fall on two.
 */
function deliveryWindow(delivery: Record<string, unknown>): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const from = date(delivery.zustellzeitfensterVon);
  const to = date(delivery.zustellzeitfensterBis);
  const start = explicitOffsetTime(from);
  const end = explicitOffsetTime(to);
  const day = (timestamp: number) => DateTime.fromMillis(timestamp, { zone: TIMEZONE }).toISODate();
  if (start && end && start.timestamp < end.timestamp && day(start.timestamp) === day(end.timestamp)) {
    return { expected_delivery_from: from, expected_delivery: to };
  }
  const first = from.slice(0, 10) || to.slice(0, 10);
  const last = to.slice(0, 10);
  if (first && last && first < last) return { expected_delivery_from: first, expected_delivery: last };
  return first ? { expected_delivery: first } : {};
}

/** The hours of today's round on DHL's live map, which its page shows in place of the window DHL planned. */
function liveWindow(details: JsonObject): ReturnType<typeof deliveryWindow> | null {
  const hours = isRecord(details.liveTracking) && isRecord(details.liveTracking.timeframe) ? details.liveTracking.timeframe : {};
  const window = deliveryWindow({ zustellzeitfensterVon: hours.from, zustellzeitfensterBis: hours.to });
  return window.expected_delivery_from?.includes('T') ? window : null;
}

/** Stages that end the round a scan announced: the recipient was missed, or the parcel waits for them or goes back. */
const ROUND_OVER: ReadonlySet<string> = new Set(['failed_attempt', 'ready_for_pickup', 'exception', 'returned', 'delivered']);

/**
 * The delivery DHL names in its newest scan that does, where its window is empty: the slot agreed for a parcel two people
 * carry, or the day a letter centre sends a letter out on. A later scan that ends that round, or that comes after its
 * day, leaves none.
 */
function scannedDelivery(events: readonly CarrierEvent[]): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  let latest = '';
  for (const { description = '', stage, time } of events) {
    const slot = agreedSlot(description);
    const [from, to] = slot ? [isoTime(slot.from, TIMEZONE)?.iso, isoTime(slot.to, TIMEZONE)?.iso] : [];
    const day = from && to ? to.slice(0, 10) : letterRoundDay(description);
    if (day) {
      if (latest > day) return {};
      return from && to ? { expected_delivery_from: from, expected_delivery: to } : { expected_delivery: day };
    }
    if (stage && ROUND_OVER.has(stage)) return {};
    const scanned = isoTime(time, TIMEZONE)?.iso.slice(0, 10) ?? '';
    if (scanned > latest) latest = scanned;
  }
  return {};
}

/** Whether a planned day is over: the parcel waits for its recipient, or its newest round missed them on that day or later. */
function dayOver(day: string, stage: string, events: readonly CarrierEvent[]): boolean {
  if (stage === 'ready_for_pickup') return true;
  const round = events.find((event) => event.stage === 'failed_attempt' || event.stage === 'out_for_delivery');
  if (round?.stage !== 'failed_attempt') return false;
  const missedOn = round.local_time ?? DateTime.fromMillis(millis(round.time), { zone: TIMEZONE }).toISODate() ?? '';
  return missedOn.slice(0, 10) >= day.slice(0, 10);
}

/** The next round's day: Monday to Saturday in Germany, as DHL delivers parcels, Monday to Friday where a partner delivers them abroad. */
const nextWorkingDay = (day: string, country: string): string => workingDayAfter(day, country, { saturdays: country === 'DE' });

function millis(value: unknown): number {
  return isoTime(value, TIMEZONE)?.timestamp ?? 0;
}

/**
 * A scan DHL places in another country, its own or a partner post's, shows
 * that country's wall clock under Germany's offset: Cargus, Canada Post and
 * CTT give the same scans the same wall clocks in their own zones. It keeps the
 * wall clock alone, for the country to date it. So does a scan under Germany's
 * offset that would come after the read, wherever it is, as an origin post's
 * relayed scan can. An offset that is not Germany's stays as DHL states it.
 */
function clock(time: string, country: string | null | undefined, readAt: number): Pick<CarrierEvent, 'time' | 'local_time'> {
  const stated = /T.*[+-]\d{2}:\d{2}$/.test(time) ? DateTime.fromISO(time, { setZone: true }) : null;
  if (!stated?.isValid || stated.offset !== stated.setZone(TIMEZONE).offset) return { time };
  const abroad = country && country !== 'DE';
  return abroad || stated.toMillis() > readAt + CLOCK_SKEW_MS ? { local_time: stated.toFormat("yyyy-MM-dd'T'HH:mm:ss") } : { time };
}

// DHL relays the origin post's steps in the country of origin without a place,
// on that post's wall clock under Germany's offset. China Post's own scans of
// its items confirm it to the minute; items from other posts keep DHL's time.
const ORIGIN_POST_ZONES: Readonly<Record<string, string>> = { CN: 'Asia/Shanghai' };
/** The origin post's steps as DHL words them, in English and in German, up to the item's export or return. */
const ORIGIN_STEP = new RegExp([
  /\bparcel cent(?:er|re) of origin\b/, /\bexport parcel cent(?:er|re)\b/, /\bexport customs\b/, /\bcountry of origin\b/,
  /\bwill be transported to the destination country\b/, /\bbooked for transport on an aircraft\b/, /\bprepared for air transport\b/,
  /\bcannot be (?:exported to|delivered in) the destination country\b/,
  /\bstart-paketzentrum\b/, /\bexport-paketzentrum\b/, /\bexportverzollung\b/, /\bursprungsland\b/,
  /\bwird ins zielland\/zielgebiet transportiert\b/, /\blufttransport\b/, /\bauf ein flugzeug gebucht\b/,
].map((pattern) => pattern.source).join('|'), 'i');
/** DHL's own scans once the item reached Germany. */
const ARRIVED = /\barrived in the destination country\b|\bim zielland\/zielgebiet eingetroffen\b|\bimport into the destination country\b|\bimport parcel cent(?:er|re)\b/i;

/** The zone of the post that sent an S10 item, when its own scans confirm DHL's copies on its clock. */
function originPostZone(number: string): string | undefined {
  return isValidS10TrackingNumber(number) ? ORIGIN_POST_ZONES[number.slice(-2)] : undefined;
}

/** An origin post's step DHL relays under Germany's offset, read on that post's clock; null when DHL states another offset. */
function originClock(time: string, zone: string): Pick<CarrierEvent, 'time' | 'local_time' | 'time_zone' | 'time_zone_basis'> | null {
  const stated = /T.*[+-]\d{2}:\d{2}$/.test(time) ? DateTime.fromISO(time, { setZone: true }) : null;
  if (!stated?.isValid || stated.offset !== stated.setZone(TIMEZONE).offset) return null;
  const wall = stated.toFormat("yyyy-MM-dd'T'HH:mm:ss");
  const read = firstOccurrence(DateTime.fromISO(wall, { zone }));
  const iso = read.isValid ? read.toISO({ suppressMilliseconds: true }) : null;
  return iso ? { time: iso, local_time: wall, time_zone: zone, time_zone_basis: 'place' } : null;
}

/** The German day of a time at German midnight, the time DHL gives a row it dates by its day alone. */
function midnightDay(time: string): string | null {
  const parsed = isoTime(time, TIMEZONE);
  if (!parsed) return null;
  const local = DateTime.fromMillis(parsed.timestamp, { zone: TIMEZONE });
  return local.toFormat('HH:mm:ss.SSS') === '00:00:00.000' ? local.toISODate() : null;
}

/**
 * Whether DHL dates the history by the day alone: a row at German midnight names that day in its
 * words, as "Die Sendung wurde am 18.11.2026 ausgeliefert." does, or in English "The item was
 * posted on 17.11.2026.".
 */
function datedByDay(scans: readonly { time: string; description: string }[]): boolean {
  return scans.some(({ time, description }) => {
    const named = /\b(?:am|on) (\d{2})\.(\d{2})\.(\d{4})\b/.exec(description);
    return named !== null && midnightDay(time) === `${named[3]}-${named[2]}-${named[1]}`;
  });
}

/**
 * The return starts DHL dates by the day alone, at midnight, on the day of a round that keeps its clock, as a partner
 * abroad reports a refusal, and the instant each comes at: right after that day's last round or failed attempt, which
 * it ends.
 */
function dayReturns<Scan extends { time: string; stage?: string; return_state?: string }>(scans: readonly Scan[]): Map<Scan, number> {
  const starts = new Map<Scan, number>();
  for (const scan of scans) {
    const day = scan.return_state || scan.stage === 'returned' ? midnightDay(scan.time) : null;
    if (!day) continue;
    const rounds = scans.filter(({ time, stage }) => (stage === 'out_for_delivery' || stage === 'failed_attempt')
      && DateTime.fromMillis(millis(time), { zone: TIMEZONE }).toISODate() === day).map(({ time }) => millis(time));
    if (rounds.length) starts.set(scan, Math.max(...rounds) + 1);
  }
  return starts;
}

/**
 * The country of each scan's clock, newest first: the one its place names. DHL can list a scan
 * abroad again without its place, at the same wall clock, as it did a parcel's arrival at its
 * parcel center of origin in Latvia. A scan without a place takes the foreign country of the
 * placed scans on both sides of it, or of the newer one when it is the oldest placed and the
 * parcel is not bound there.
 */
function clockCountries(locations: readonly string[], bound: string | undefined): (string | null)[] {
  const placed = locations.map((location) => (location ? countryCode(location) ?? null : null));
  return placed.map((country, index) => {
    if (locations[index]) return country;
    let newer = index - 1;
    while (newer >= 0 && !locations[newer]) newer -= 1;
    const older = locations.findIndex((location, at) => at > index && location);
    const abroad = newer >= 0 ? placed[newer] : null;
    if (!abroad || abroad === 'DE') return null;
    return (older >= 0 ? placed[older] === abroad : bound !== abroad) ? abroad : null;
  });
}

/** The destination country DHL names in `zielland`, never more of the address. */
function destination(details: Record<string, unknown>): Pick<CarrierResult, 'destination_country' | 'destination_country_name'> {
  const name = clean(details.zielland, 60);
  if (!name) return {};
  const code = countryCode(name);
  return code ? { destination_country: code } : { destination_country_name: name };
}

/** Whether the record lists a scan. */
function hasScans(shipment: JsonObject): boolean {
  const details = isRecord(shipment.sendungsdetails) ? shipment.sendungsdetails : {};
  const timeline = isRecord(details.sendungsverlauf) ? details.sendungsverlauf : {};
  return Array.isArray(timeline.events) && timeline.events.some(isRecord);
}

function noData(): CarrierResult {
  return { status: 'unknown', last_status_text: 'DHL has not published tracking information for this shipment yet', last_update: null, expected_delivery: null, events: [] };
}

/** The one shipment DHL returned for the requested number. */
function matchingShipment(payload: unknown, trackingNumber: string): JsonObject {
  const requested = normalizeDHLTrackingNumber(trackingNumber);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'DHL returned an invalid tracking response');
  if (payload.rateLimited === true || payload.isRateLimited === true) throw new RateLimitedError(PROVIDER);
  if (!Array.isArray(payload.sendungen)) throw new SchemaError(PROVIDER, 'DHL returned an invalid tracking response');
  if (payload.sendungen.length === 0) throw new SchemaError(PROVIDER, 'DHL returned an empty tracking response');
  const matches = payload.sendungen.filter(isRecord).filter((shipment) => {
    const info = isRecord(shipment.sendungsinfo) ? shipment.sendungsinfo : {};
    const details = isRecord(shipment.sendungsdetails) ? shipment.sendungsdetails : {};
    const numbers = isRecord(details.sendungsnummern) ? details.sendungsnummern : {};
    return [shipment.id, info.gesuchteSendungsnummer, numbers.sendungsnummer]
      .some((value) => clean(value, 64).toUpperCase() === requested);
  });
  if (matches.length !== 1) throw new SchemaError(PROVIDER, 'DHL did not return one matching shipment');
  return matches[0]!;
}

/**
 * DHL holds several shipments under the number and shows this one for its recipient's postcode.
 * Its page then sends the postcode with the record's `international` flag. Not when the record
 * names no shipment, or asks for the sender's postcode or the shipping date instead.
 */
function recipientPostcodeAsked(payload: unknown, trackingNumber: string): { international: boolean } | null {
  const shipment = matchingShipment(payload, trackingNumber);
  const details = isRecord(shipment.sendungsdetails) ? shipment.sendungsdetails : {};
  const missing = isRecord(shipment.sendungNichtGefunden) ? shipment.sendungNichtGefunden : {};
  if (shipment.plzBenoetigt !== true || shipment.versandDatumBenoetigt === true || details.isShipperPlz === true
    || Object.values(missing).some((flag) => flag === true)) return null;
  return { international: details.international === true };
}

/** DHL holds the parcel, but not for the postcode given: the owner has to correct it. */
function postcodeMismatch(retryAfterMs?: number): InputRequiredError {
  return new InputRequiredError(PROVIDER, 'the delivery postcode', 'DHL has the parcel, but not for this postcode', {
    reason: 'postcode_mismatch', ...(retryAfterMs !== undefined && retryAfterMs > 0 ? { retryAfterMs } : {}),
  });
}

/**
 * DHL refuses a postcode with its "Your input was incorrect" message, and after repeated ones
 * with the time it accepts another. Other refusals stay HTTP errors.
 */
function refusedPostcode(value: unknown): InputRequiredError | null {
  if (!isRecord(value)) return null;
  if (typeof value.blockTime === 'number') return postcodeMismatch(value.blockTime - Date.now());
  return /\bincorrect\b/i.test(clean(value.error)) ? postcodeMismatch() : null;
}

/** The newest day DHL's booked receiving option names, which DHL keeps the parcel until. */
function newestBookedDay(rows: readonly JsonObject[]): string | null {
  return rows.map((event) => ({ time: date(event.datum), day: bookedDay(clean(event.status)) }))
    .filter((option) => option.day).sort((left, right) => millis(right.time) - millis(left.time))[0]?.day ?? null;
}

/** The rows of a shipment's history. */
function historyRows(shipment: JsonObject): JsonObject[] {
  const details = isRecord(shipment.sendungsdetails) ? shipment.sendungsdetails : {};
  const timeline = isRecord(details.sendungsverlauf) ? details.sendungsverlauf : {};
  return (Array.isArray(timeline.events) ? timeline.events : []).filter(isRecord);
}

// DHL's handover of an import to customs, in its summary ("Handing over to customs") and its scan ("The shipment has been
// handed over to customs. A letter with your customs information is on its way to you.", "an den Zoll übergeben").
const CUSTOMS_HANDOVER = /\bhand(?:ed|ing) over to customs\b|\ban den zoll übergeben\b|\bübergabe an (?:den )?zoll\b/i;

/**
 * Who the parcel is for and who took it, as DHL's page labels them: `panEmpfaenger` is "Recipient:", and
 * `zustellung.empfaenger` "Delivered to:", which can be a neighbour: an address beside it other than the recipient's says where the parcel
 * is. A pick-up order (`OPTIMA`) names the place of its collection in `panEmpfaenger` instead.
 */
function people(details: JsonObject, delivery: JsonObject, delivered: boolean): Pick<CarrierResult, 'receiver_name' | 'receiver_address' | 'signed_by' | 'delivery_note'> {
  const person = (value: unknown) => {
    const { name, strasse, ort } = isRecord(value) ? value : {};
    return { name: clean(name, 160), address: [clean(strasse, 160), clean(ort, 160)].filter(Boolean) };
  };
  const to = person(details.quelle === 'OPTIMA' ? null : details.panEmpfaenger);
  const taker = person(delivered ? delivery.empfaenger : null);
  const elsewhere = to.address.length === 2 && taker.address.length === 2 && to.address.join() !== taker.address.join();
  return {
    ...(to.name ? { receiver_name: to.name } : {}),
    ...(to.address.length ? { receiver_address: to.address.join('\n') } : {}),
    ...(taker.name ? { signed_by: taker.name } : {}),
    ...(elsewhere ? { delivery_note: taker.address.join(', ') } : {}),
  };
}

/** The shipper, the letter service and the number abroad DHL's page shows beside a shipment. */
function shipmentFacts(details: JsonObject, trackingNumber: string): Pick<CarrierResult, 'sender_name' | 'service_name' | 'international_tracking_number'> {
  const sender = isRecord(details.versender) ? clean(details.versender.name, 160) : '';
  const service = clean(details.produktName, 80);
  const abroad = isRecord(details.sendungsnummern) ? clean(details.sendungsnummern.internationaleSendungsnummer, 40).toUpperCase() : '';
  return {
    ...(sender ? { sender_name: sender } : {}),
    ...(service ? { service_name: service } : {}),
    ...(/^[A-Z0-9]{8,40}$/.test(abroad) && abroad !== normalizeDHLTrackingNumber(trackingNumber) ? { international_tracking_number: abroad } : {}),
  };
}

/** Read the shipment DHL's record holds under the number: its scans, state, delivery window, country and people. */
export function parseDHLTrackingResponse(payload: unknown, trackingNumber: string, readAt = Date.now()): CarrierResult {
  const shipment = matchingShipment(payload, trackingNumber);
  const missing = isRecord(shipment.sendungNichtGefunden) ? shipment.sendungNichtGefunden : {};
  // DHL's search behind the page failed: the record names the number, but its not-found flags
  // say nothing about the parcel, which DHL's page then shows no scans for, however many it has.
  if (shipment.shipmentSearchBackendError === true && !hasScans(shipment)) {
    throw new IndeterminateError(PROVIDER, 'DHL’s shipment search failed');
  }
  if (shipment.plzBenoetigt === true || shipment.versandDatumBenoetigt === true) {
    // DHL asks the recipient's postcode to show a parcel it holds; a record it also calls not found names none.
    const held = shipment.plzBenoetigt === true && !Object.values(missing).some((flag) => flag === true);
    throw new InputRequiredError(PROVIDER, 'a postcode or shipping date', 'DHL requires additional verification on its tracking website',
      held ? { reason: 'parcel_found' } : undefined);
  }
  // DHL Paket's tracker answered that it holds no Paket shipment under the number. Another DHL
  // service may still know it, so it stays inconclusive, but it is an answer, not an outage.
  if (missing.keineDhlPaketSendung === true || missing.sendungsnummerNichtSuchbar === true) {
    throw new IndeterminateError(PROVIDER, 'This DHL service needs its own tracking website', { reason: 'portal_not_found' });
  }
  const details = isRecord(shipment.sendungsdetails) ? shipment.sendungsdetails : {};
  const timeline = isRecord(details.sendungsverlauf) ? details.sendungsverlauf : {};
  if (timeline.events !== undefined && !Array.isArray(timeline.events)) throw new SchemaError(PROVIDER, 'DHL returned invalid tracking events');
  const rows = (Array.isArray(timeline.events) ? timeline.events : []).filter(isRecord);
  // Arrival notices link to the delivery operator. The catalog resolves its
  // identity; the host still confirms progress through that operator's adapter.
  // The reader sees the notice without the link.
  const deliveryCarrier = carrierIdFromPartnerLinks(rows.map((event) => clean(event.status)), 'dhl');
  // The day the recipient chose ("Preferred delivery"), beside the scan that books it.
  const booked = newestBookedDay(rows) ?? (date(isRecord(details.services) ? details.services.wunschtag : '').slice(0, 10) || null);
  const scans = rows.flatMap((event) => {
    const description = withoutPartnerLink(clean(event.status));
    if (!description || BOOKED_OPTION.test(description)) return [];
    return [{ time: date(event.datum), location: clean(event.ort, 160), description, stage: stageForText(description),
      ...(goesBack(description) ? { return_state: 'under_way' as const } : {}) }];
  });
  if (listsNewestFirst(scans) === false) scans.reverse();
  // A pre-advice dated after a scan that moved the parcel is a notice, not movement: it is left
  // out, so the stage cannot move back. One dated first, or with the first move, stays registered.
  const firstMove = Math.min(...scans.filter((scan) => scan.time && movedParcel(scan.description)).map((scan) => millis(scan.time)));
  const byDayAlone = dayReturns(scans);
  // A parcel DHL stopped in the destination country and then scans at the parcel centre it came from is on its way back
  // from the stop on. DHL can date the two at one instant: the arrival at that centre comes second, however DHL lists them.
  const stops = scans.filter((scan) => scan.time && stoppedAbroad(scan.description));
  const atOrigin = scans.filter((scan) => scan.time && atOriginCentre(scan.description));
  for (const stop of stops) if (atOrigin.some((scan) => millis(scan.time) >= millis(stop.time))) Object.assign(stop, { return_state: 'under_way' });
  // So does the way back that starts at the instant of the missed door it follows.
  const missed = scans.filter((scan) => scan.time && scan.stage === 'failed_attempt');
  const comesSecond = (scan: (typeof scans)[number]) => (atOrigin.includes(scan) ? stops : goesBack(scan.description) ? missed : [])
    .some((first) => millis(first.time) === millis(scan.time));
  const instant = (scan: (typeof scans)[number]) => byDayAlone.get(scan) ?? millis(scan.time) + (comesSecond(scan) ? 1 : 0);
  const kept = scans.filter((scan) => !(scan.time && preAdvice(scan.description) && millis(scan.time) > firstMove))
    .sort((left, right) => instant(right) - instant(left)).slice(0, 100);
  // The recipient's order for the delivery names the address's country, but DHL logs it in Germany (`RECIPIENT_ORDER`).
  const ordered = kept.map((scan) => RECIPIENT_ORDER.test(scan.description));
  const countries = clockCountries(kept.map((scan, index) => (ordered[index] ? '' : scan.location)), destination(details).destination_country);
  // In a history DHL dates by the day, a row at midnight keeps its day alone, not a midnight scan.
  const byDay = datedByDay(kept);
  // The origin post's steps come before DHL's own arrival in Germany.
  const originZone = originPostZone(trackingNumber);
  const arrived = Math.min(...kept.filter((scan) => ARRIVED.test(scan.description)).map((scan) => millis(scan.time)));
  const events: CarrierEvent[] = kept.map(({ time, ...event }, index) => {
    const day = byDay || byDayAlone.has(kept[index]!) ? midnightDay(time) : null;
    const origin = originZone && !day && !event.location && ORIGIN_STEP.test(event.description) && millis(time) < arrived
      ? originClock(time, originZone) : null;
    return { ...event, ...(day ? { local_time: day } : origin ?? clock(time, ordered[index] ? null : countries[index], readAt)) };
  });
  // A refused redirect, a Packstation as the address or the recipient's order is a notice: it keeps the stage of the scan before it.
  events.forEach((event, index) => {
    if (keepsStage(event.description ?? '')) {
      const before = events.slice(index + 1).find((older) => !keepsStage(older.description ?? ''));
      Object.assign(event, { stage: before?.stage ?? 'registered', stage_source: 'none' }, before?.return_state && { return_state: before.return_state });
    }
  });
  // A shipment DHL flags as sent back and delivered went back to its sender: its delivery is the return's end.
  const sentBack = details.ruecksendung === true;
  const returnEnd = details.istZugestellt === true && sentBack ? events.findIndex((event) => event.stage === 'delivered') : -1;
  if (returnEnd >= 0) events[returnEnd]!.stage = 'returned';
  // A second acceptance after the parcel moved on, as the courier's pickup ("Die Sendung wurde abgeholt.") minutes after
  // DHL took the parcel out of the Packstation the sender posted it in, is that move, not a step back.
  let accepted = false;
  let moved = false;
  for (const event of [...events].reverse()) {
    if (event.stage === 'accepted' && accepted && moved) event.stage = 'in_transit';
    accepted ||= event.stage === 'accepted';
    moved ||= accepted && event.stage === 'in_transit';
  }
  // The moves after DHL's latest return start carry the parcel back to the sender, up to that delivery when there is one,
  // and so do the round after it, a missed one and the wait at a branch while DHL flags the shipment as sent back. DHL
  // flags one left uncollected past its storage period so too: its return starts there, without a scan that says so.
  const older = events.slice(returnEnd + 1);
  const starts = (event: CarrierEvent) => event.return_state === 'under_way' || event.stage === 'returned' || (sentBack && storageEnded(event.description ?? ''));
  for (const event of older.slice(0, returnTrip(older, starts, sentBack))) if (event.stage) Object.assign(event, onReturnLeg(event.stage as Stage));
  const summary = withoutPartnerLink(clean(timeline.status));
  if (!events.length && !summary && details.istZugestellt !== true) {
    if (Object.values(missing).some((flag) => flag === true)) return noData();
    throw new SchemaError(PROVIDER, 'DHL returned no usable tracking status');
  }
  // DHL can leave its status, and the day it dates it, behind the scans it goes on listing: "In Zustellung" still headed a
  // parcel DHL had since sent abroad again. The newest scan that says where the parcel is, no notice, forecast or
  // unknown sentence, decides then.
  const dated = date(timeline.datumAktuellerStatus);
  const movedOn = kept.findIndex(({ description }) => !keepsStage(description) && !announcesRound(description)
    && !['', 'pending'].includes(stageForText(description, '')));
  // Its "ready for collection" also gives way to a stop in the destination country, or a scan at the origin's parcel
  // centre, at its own instant. No other scan does there: a pickup's own scan and its summary share an instant.
  const turnedBack = stageForText(summary, '') === 'ready_for_pickup'
    && [...stops, ...atOrigin].some((scan) => millis(scan.time) === millis(dated));
  const outdated = Boolean(dated) && details.istZugestellt !== true && movedOn >= 0
    && (millis(kept[movedOn]!.time) > millis(dated) || turnedBack);
  // Nor is a pre-advice DHL gives as its summary once a scan moved the parcel: the newest scan is.
  const currentText = (outdated ? events[movedOn]!.description : preAdvice(summary) && Number.isFinite(firstMove) ? '' : summary)
    || events[0]?.description || 'Delivered';
  const fallback = Number(timeline.fortschritt) <= 1 ? 'registered' : String(events[0]?.stage || 'in_transit');
  // DHL flags as delivered an import it handed over to customs, with a letter telling the recipient how to clear it: its
  // own leg ends there, and the parcel waits at customs for its recipient, unless a later scan delivered it.
  const atCustoms = details.istZugestellt === true && details.ruecksendung !== true
    && [currentText, events[0]?.description ?? ''].some((text) => CUSTOMS_HANDOVER.test(text))
    && !events.some((event) => event.stage === 'delivered');
  const reported = details.istZugestellt === true && !atCustoms
    ? details.ruecksendung === true ? 'returned' : 'delivered'
    : outdated ? events[movedOn]!.stage! : keepsStage(currentText) || announcesRound(currentText) ? fallback : stageForText(currentText, fallback);
  // DHL heads a round that ends in the return with "Delivery not possible": the newest scan says the parcel goes back.
  // A move on the way back, which DHL sums up as the move itself, keeps the return, without a delivery date, as do
  // the round to the sender of a shipment DHL flags as sent back ("In Zustellung") and its wait at the sender's branch.
  const latest = events[0]?.stage;
  const goingBack = latest !== undefined && events[0]?.return_state === 'under_way';
  const stage = (reported === 'failed_attempt' && (latest === 'exception' || latest === 'returned'))
    || ((goingBack || latest === 'returned') && (reported === 'in_transit' || reported === 'customs' || (sentBack && ['out_for_delivery', 'ready_for_pickup'].includes(reported))))
    // Nor does a second acceptance DHL sums up after the parcel moved on.
    || (reported === 'accepted' && latest === 'in_transit' && moved) ? latest : reported;
  const delivery = isRecord(details.zustellung) ? details.zustellung : {};
  const finished = ['delivered', 'returned'].includes(stage) || (stage === 'exception' && (goingBack || goesBack(currentText)));
  const windowed = finished ? {} : liveWindow(details) ?? deliveryWindow(delivery);
  const named = finished || windowed.expected_delivery || booked ? windowed : scannedDelivery(events);
  const stated = kept[0]?.time && millis(kept[0].time) > millis(dated) ? '' : dated;
  const newest = events[0];
  // A round DHL missed for its own reasons, or a parcel it left for the next one, as the newest scan puts the delivery
  // off to the next working day: the day DHL planned no longer stands, though its reply can still carry that day's
  // window, unless DHL or the recipient names a later one. So does the round DHL announces after a failed attempt, in that
  // scan or in the summary it dates with it.
  const announced = [newest?.description ?? '', stated ? currentText : ''].some(nextDayRound);
  const missedAt = !finished && newest && announced ? millis(kept[0]?.time) : 0;
  const missedOn = missedAt ? DateTime.fromMillis(missedAt, { zone: TIMEZONE }).toISODate() : null;
  const day = named.expected_delivery ?? (finished ? null : booked);
  // The day of a round that is over can stay in DHL's reply, and the recipient's booking always stays in its history.
  const over = Boolean(day) && dayOver(day!, stage, events);
  const window = over ? {} : named;
  const planned = over ? null : day;
  const putOff = missedOn && !(planned && planned.slice(0, 10) > missedOn) ? nextWorkingDay(missedOn, countries[0] || 'DE') : null;
  // The status DHL dates as its newest scan abroad keeps that scan's wall clock, and in a history dated
  // by the day, that scan's day. One DHL dates as the origin post's newest step takes that step's time.
  const relayed = newest?.time_zone && stated && DateTime.fromISO(stated, { setZone: true }).toFormat("yyyy-MM-dd'T'HH:mm:ss") === newest.local_time
    ? newest.time : undefined;
  const local = !relayed && newest?.local_time && (!stated || clock(stated, countries[0], readAt).local_time === newest.local_time
    || midnightDay(stated) === newest.local_time)
    ? newest.local_time : undefined;
  return {
    status: statusForStage(stage), current_stage: stage,
    last_status_text: currentText,
    last_update: relayed ?? (local ? null : stated || newest?.time || null),
    ...(local ? { last_update_local: local } : {}),
    expected_delivery: putOff ?? planned,
    ...(!putOff && window.expected_delivery_from ? { expected_delivery_from: window.expected_delivery_from } : {}),
    timezone: TIMEZONE, events,
    ...(deliveryCarrier ? { delivery_carrier: deliveryCarrier } : {}),
    ...destination(details),
    ...people(details, delivery, stage === 'delivered'),
    ...shipmentFacts(details, trackingNumber),
  };
}

/**
 * DHL answered with a redirect, an unauthorized status or a non-JSON body:
 * the session is no longer accepted and has to be established again, from a
 * browser when plain HTTP keeps being refused.
 */
export class DHLSessionError extends ChallengeError {
  constructor(options?: CarrierErrorOptions) {
    super(PROVIDER, 'DHL rejected the tracking session', options);
    this.name = 'DHLSessionError';
  }
}

/** A rejected session or an interrupted read may be retried; anything else is an answer. */
/**
 * DHL's edge stops answering a session about two hours after it was opened. It
 * does not reject it: the request hangs until the timeout, and only then does
 * the renewal below succeed in well under a second. Replace the session before
 * that age so the refresh that crosses it does not wait out the timeout first.
 */
const SESSION_MAX_AGE_MS = 100 * 60_000;

function renewable(error: unknown): boolean {
  return error instanceof DHLSessionError || error instanceof UpstreamNetworkError;
}

/** DHL's route failing (404 or 410): for a session kept from an earlier lookup, one fresh session tells its age from an outage. */
function routeFailed(error: unknown): boolean {
  return error instanceof IndeterminateError && error.reason === 'route_failed';
}

/** What every request of one lookup shares: a signal that aborts on the caller's signal or a spent budget, and when that budget ends. */
type Limits = Pick<LookupBudget, 'signal' | 'deadline'>;

/** A request's own timeout, shortened to what is left of the lookup budget. */
function capped(timeoutMs: number, { deadline }: Limits): number {
  return Math.max(1, Math.floor(Math.min(timeoutMs, deadline - performance.now())));
}

/** A lookup that was cancelled or ran out of time starts nothing more: no renewal, no browser. */
function over(signal: AbortSignal | undefined, deadline: number): boolean {
  return signal?.aborted === true || deadline - performance.now() < 1;
}

/** DHL's search for one number, worded in the language asked. */
function searchUrl(number: string, language: DHLLanguage): URL {
  const url = new URL(`${ORIGIN}${DATA_PATH}/search`);
  url.search = new URLSearchParams({ piececode: number, noRedirect: 'true', language }).toString();
  return url;
}

class DHLSession {
  readonly jar = new CookieJar();
  readonly fetcher: typeof fetch;
  private userAgent = USER_AGENT;
  private token = '';
  private wg = '0';

  constructor(readonly timeoutMs: number, fetcher?: typeof fetch) {
    this.fetcher = makeFetchCookie(fetcher ?? fetch, this.jar);
  }

  async seed(cookies: unknown[], userAgent: unknown): Promise<void> {
    this.userAgent = clean(userAgent, 1_024) || USER_AGENT;
    for (const value of cookies) {
      if (!isRecord(value)) continue;
      const domain = clean(value.domain).toLowerCase().replace(/^\./, '');
      if (domain !== 'dhl.de' && !domain.endsWith('.dhl.de')) continue;
      const name = clean(value.name);
      if (!name || typeof value.value !== 'string') continue;
      const path = clean(value.path).startsWith('/') ? clean(value.path) : '/';
      await this.jar.setCookie(new Cookie({
        key: name, value: value.value, domain, path,
        secure: value.secure === true, httpOnly: value.httpOnly === true,
        expires: typeof value.expires === 'number' && value.expires > 0 ? new Date(value.expires * 1_000) : 'Infinity',
      }), `https://${domain}${path}`);
    }
  }

  async fetch(number: string, limits: Limits, postcode?: string | null, language: DHLLanguage = 'en'): Promise<CarrierResult> {
    if (!this.token) {
      const config = await this.request(CONFIG_URL, limits);
      if (typeof config.verfolgenCsrfToken !== 'string' || !config.verfolgenCsrfToken) throw new DHLSessionError();
      this.token = config.verfolgenCsrfToken;
      this.wg = typeof config.initialWG === 'number' ? String(config.initialWG) : '0';
    }
    const payload = await this.request(searchUrl(number, language), limits);
    const asked = postcode ? recipientPostcodeAsked(payload, number) : null;
    if (!asked) return this.withBookedDay(parseDHLTrackingResponse(payload, number), payload, number, limits, language);
    const answer = await this.request(SHIPMENT_URL, limits, { piececode: number, zip: postcode, international: asked.international });
    if (recipientPostcodeAsked(answer, number)) throw postcodeMismatch();
    return this.withBookedDay(parseDHLTrackingResponse(answer, number), answer, number, limits, language);
  }

  /**
   * German names the recipient's booked delivery day without its date ("Für diese Sendung wurde ein Liefertag als
   * Empfangsoption vorgemerkt."), English with it. A German reply with that booking and no other expected delivery
   * reads the day from the English reply while the parcel is on its way; a failed read keeps the German answer.
   */
  private async withBookedDay(result: CarrierResult, reply: unknown, number: string, limits: Limits, language: DHLLanguage): Promise<CarrierResult> {
    if (language !== 'de' || result.expected_delivery || result.current_stage === 'delivered' || result.current_stage === 'returned' || result.events?.[0]?.return_state
      || !historyRows(matchingShipment(reply, number)).some((row) => BOOKED_OPTION.test(clean(row.status)) && !bookedDay(clean(row.status)))
      || limits.deadline - performance.now() < 2_000) return result;
    try {
      const day = newestBookedDay(historyRows(matchingShipment(await this.request(searchUrl(number, 'en'), limits), number)));
      return day && !dayOver(day, result.current_stage ?? '', result.events ?? []) ? { ...result, expected_delivery: day } : result;
    } catch (error) {
      if (limits.signal?.aborted) throw error;
      return result;
    }
  }

  /** A read, or with a body the JSON POST DHL's page sends, which carries no `verfolgen-wg`. */
  private async request(url: string | URL, limits: Limits, body?: JsonObject): Promise<JsonObject> {
    const { response, bytes } = await fetchBounded(url, {
      signal: limits.signal,
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: {
        Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent': this.userAgent, Referer: TRACKING_PAGE,
        'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(this.token ? { 'verfolgen-CSRF-token': this.token, ...(body ? {} : { 'verfolgen-wg': this.wg }) } : {}),
      },
    }, {
      provider: PROVIDER, timeoutMs: capped(this.timeoutMs, limits), maxBytes: MAX_BYTES,
      fetcher: this.fetcher, redirect: 'manual', allowHttpError: true,
    });
    if ([301, 302, 303, 307, 308, 401, 403, 419].includes(response.status)) throw new DHLSessionError();
    // DHL answers a number it does not know with not-found flags in its JSON (`sendungNichtGefunden`), never with a
    // status. A 404 or 410 is its route failing: DHL's own page met a "404 - Not Found" page on every search while its
    // search was down, and read as not found, every parcel DHL holds would have been.
    if (response.status === 404 || response.status === 410) {
      throw new IndeterminateError(PROVIDER, `DHL's tracking route answered HTTP ${response.status}`, { status: response.status, reason: 'route_failed' });
    }
    const json = response.headers.get('content-type')?.includes('application/json') === true;
    if (!response.ok) {
      let refused: InputRequiredError | null = null;
      if (body && json && response.status < 500) {
        try {
          refused = refusedPostcode(parseJsonBytes(bytes, PROVIDER));
        } catch {
          // An unreadable refusal stays the HTTP error it is.
        }
      }
      throw refused ?? new UpstreamHttpError(PROVIDER, response.status);
    }
    if (!json) throw new DHLSessionError();
    const value = parseJsonBytes(bytes, PROVIDER);
    if (!isRecord(value)) throw new SchemaError(PROVIDER, 'DHL returned an invalid tracking response');
    const token = response.headers.get('verfolgen-CSRF-token');
    if (token) this.token = token;
    return value;
  }
}

export interface DHLTrackerOptions {
  /** Budget for one browser solve; also the ceiling for the whole lookup. */
  timeoutMs?: number;
  /** Budget for a single HTTP request of the direct session. */
  directTimeoutMs?: number;
  budgetMs?: number;
  /** The host's browser service, or null when none is configured. */
  trawl?: TrawlClient | null;
  fetcher?: typeof fetch;
  recorder?: StepRecorder;
  /** Clock used for the session age; injectable for tests. */
  now?: () => number;
}

export class DHLTracker {
  readonly timeoutMs: number;
  readonly directTimeoutMs: number;
  readonly budgetMs: number;
  private readonly trawl: TrawlClient | null;
  private readonly fetcher?: typeof fetch;
  private readonly recorder: StepRecorder;
  private readonly serialize = singleFlight();
  private readonly now: () => number;
  private session: DHLSession | null = null;
  private sessionOpenedAt = 0;

  constructor(options: DHLTrackerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.directTimeoutMs = options.directTimeoutMs ?? 15_000;
    // Two direct sessions (config plus search each) and a browser solve
    // followed by the session it seeds, with room for the transport itself.
    this.budgetMs = options.budgetMs ?? this.timeoutMs + 4 * this.directTimeoutMs + 30_000;
    this.trawl = options.trawl ?? null;
    this.fetcher = options.fetcher;
    this.recorder = options.recorder ?? NOOP_RECORDER;
    this.now = options.now ?? Date.now;
  }

  private open(session: DHLSession): DHLSession {
    this.session = session;
    this.sessionOpenedAt = this.now();
    return session;
  }

  /**
   * Lookups share one session, so two parcels never renew it at the same time. The recipient's
   * postcode is sent only when DHL asks for it. `language` words the scans.
   */
  async fetch(
    trackingNumber: string, context: TrackingContext = {}, postcode?: string | null, language: DHLLanguage = 'en',
  ): Promise<CarrierResult> {
    const number = normalizeDHLTrackingNumber(trackingNumber);
    const zip = postcode ? deliveryPostcodeText(postcode) : null;
    if (zip !== null && !DELIVERY_POSTCODE.test(zip)) throw new InvalidInputError(PROVIDER, 'DHL delivery postcode is invalid');
    return takeTurn(this.serialize, 'dhl', context, (left) => this.lookup(number, left, zip, language));
  }

  /**
   * Whether DHL Paket knows the number, over HTTP alone: the direct session,
   * renewed as for a lookup, and never the browser. DHL's explicit no-data
   * answer is unknown; a postcode request for a parcel DHL holds is known; a
   * rejected session or another DHL service stays inconclusive.
   */
  async recognizes(trackingNumber: string, context: TrackingContext = {}): Promise<Recognition> {
    return takeTurn(this.serialize, 'dhl', context, (left) => {
      const { signal, deadline } = lookupBudget(left, 4 * this.directTimeoutMs, PROVIDER);
      return recognizeFromLookup(async () => {
        try {
          return await this.direct(normalizeDHLTrackingNumber(trackingNumber), { signal, deadline });
        } catch (error) {
          if (renewable(error)) this.session = null;
          throw error;
        }
      });
    });
  }

  private async lookup(number: string, context: TrackingContext, postcode: string | null, language: DHLLanguage): Promise<CarrierResult> {
    const { signal } = context;
    // The caller may have left while the lookup waited for its turn.
    signal?.throwIfAborted();
    const budgetMs = context.budgetMs ?? this.budgetMs;
    const deadline = performance.now() + budgetMs;
    // The direct step's own signal: once it has aborted, the lookup is over and no browser follows.
    let ended: AbortSignal | undefined;
    const trawl = this.trawl;
    try {
      return await runSteps<CarrierResult>({ carrier: 'dhl', budgetMs, signal, recorder: this.recorder }, [
        {
          id: 'direct',
          run: (step) => {
            ended = step.signal;
            return this.direct(number, { signal: step.signal, deadline }, postcode, language);
          },
        },
        {
          id: 'trawl', enabled: trawl !== null,
          recovers: (error) => renewable(error) && !over(ended, deadline),
          run: (step) => this.browser(trawl!, number, { signal: step.signal, deadline }, postcode, language),
        },
      ]);
    } catch (error) {
      // A session that ended the lookup is never reused by the next one.
      if (renewable(error)) this.session = null;
      throw error;
    }
  }

  /** The direct session, renewing a stale one or an interrupted read once. */
  private async direct(number: string, limits: Limits, postcode?: string | null, language: DHLLanguage = 'en'): Promise<CarrierResult> {
    if (this.session !== null && this.now() - this.sessionOpenedAt >= SESSION_MAX_AGE_MS) this.session = null;
    const cached = this.session !== null;
    const session = this.session ?? this.open(new DHLSession(this.directTimeoutMs, this.fetcher));
    try {
      return await session.fetch(number, limits, postcode, language);
    } catch (error) {
      // A fresh session that was rejected outright needs a browser, not a
      // second identical attempt; a cached one may simply have expired, and
      // DHL's route failing for it may be its age too.
      if (!(renewable(error) || (cached && routeFailed(error))) || (!cached && !(error instanceof UpstreamNetworkError))) throw error;
      if (over(limits.signal, limits.deadline)) throw error;
      return await this.open(new DHLSession(this.directTimeoutMs, this.fetcher)).fetch(number, limits, postcode, language);
    }
  }

  /** A solved browser session, replayed over HTTP with its cookies and user agent. */
  private async browser(
    trawl: TrawlClient, number: string, limits: Limits, postcode: string | null, language: DHLLanguage,
  ): Promise<CarrierResult> {
    this.session = null;
    const timeoutMs = capped(this.timeoutMs, limits);
    const solved = await trawl.scrape(
      { url: dhlTrackingUrl(number), skipHttp: true, maxTier: 3, maxTimeout: timeoutMs },
      { provider: `TRAWL while fetching ${PROVIDER}`, timeoutMs, maxBytes: 10_000_000, fetcher: this.fetcher, signal: limits.signal },
    );
    const session = new DHLSession(this.directTimeoutMs, this.fetcher);
    await session.seed(solved.cookies, solved.userAgent);
    const result = await session.fetch(number, limits, postcode, language);
    this.open(session);
    return result;
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new DHLTracker({
    fetcher: environment.fetcher, trawl: environment.trawl, recorder: environment.recorder,
  });
  return {
    id: 'dhl',
    steps: ['direct', 'trawl'],
    // DHL words its scans in German or English: a German reader reads German, anyone else English.
    track: (input, context) => tracker.fetch(input.number, context, input.postcode, readerLanguage(input, ['de']) ?? 'en'),
    recognize: (number, context) => tracker.recognizes(number, context),
  };
};
