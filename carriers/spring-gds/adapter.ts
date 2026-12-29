
/**
 * PostNL international tracking (carrier id `spring-gds`).
 *
 * The folder keeps the historical `spring-gds` id for parcels and clients that
 * already store it; the carrier is presented as PostNL everywhere else. Spring
 * GDS is PostNL's international subsidiary and its mailingtechnology.com
 * portal shows the same barcode (see this folder's README).
 *
 * `postnl.post` hands out a visitor token that lasts a day to anyone who asks,
 * then accepts a batch tracking request with it. The tracker keeps the token
 * for its later lookups. Both calls replay once after a transport failure or an
 * HTTP 502/503/504. The token call replays after an HTTP 429 only when it
 * supplies a short, valid `Retry-After` that ends before the lookup does. The
 * tracking call's quota is kept by several backends and shared with every
 * visitor, so a 429 there is replayed every 2 s, and just after each wait PostNL
 * names, until the lookup's deadline. A 429 left standing names how many tries
 * the call made and the wait PostNL asked for.
 *
 * The response echoes the requested barcodes, so the item whose `item` equals
 * the requested number is the only one read. PostNL answers an unknown barcode
 * with an ordinary item that has no events and says so in `message`.
 *
 * A 3S barcode sent within the Netherlands is not there, nor an item posted at
 * PostNL's counters for abroad: PostNL's domestic tracker on jouw.postnl.nl shows
 * them, given the barcode, the country and the delivery postcode, as it shows a
 * postal item from abroad PostNL delivers under its S10 number. With a Dutch postcode, or another country's postcode given
 * with that country, that tracker is asked first.
 */
import { recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { DateTime } from 'luxon';
import {
  IndeterminateError, InputRequiredError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError,
  UpstreamHttpError, UpstreamNetworkError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { runSteps } from '../../core/runner/index.js';
import { paused } from '../../core/runner/pause.js';
import { classifyWording, languageStageStatus, type ClassifiedStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { readReturnLeg } from '../../core/status/returnLeg.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { countryCode, countryTimeZone, explicitOffsetTime, firstOccurrence, mislabeledWallTime, settleGuessedClocks, type FeedClock, type ParsedTime } from '../../core/time/index.js';
import { fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { transportOf } from '../../core/transport/transportOf.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { postnlCustomsZone, postnlDestinationZone } from './clock.js';
import { categoryKey, postNLCode, postNLDomesticNote, postNLDomesticNotice, postNLDomesticStage, postNLLockerReminder, postNLReturning, postNLStatus } from './status.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';

/** Stages that show the parcel has moved. */
const MOVED = new Set<Stage>(['in_transit', 'out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered', 'returned']);
/** The categories of an item PostNL does not have yet: Spring's notice to PostNL and its own preparation. */
const BEFORE_POSTNL = new Set(['pre-advised', 'preparing']);
const PROVIDER = 'PostNL';
const RECOGNIZED = new RegExp(CARRIER_DEFINITIONS['spring-gds']?.tracking.recognitionPattern ?? '(?!)');
const TOKEN_URL = 'https://postnl.post/api/v1/auth/token';
const TRACK_URL = 'https://postnl.post/api/v1/tracking-items';
const DOMESTIC_URL = 'https://jouw.postnl.nl/track-and-trace/api/trackAndTrace';
const TOKEN_TIMEOUT_MS = 10_000;
const DOMESTIC_TIMEOUT_MS = 10_000;
// How long the international tracker may take to add its scans to a domestic answer: it answers in a second or two
// unless its quota is full, and the domestic answer does not wait out its replays.
const HISTORY_TIMEOUT_MS = 8_000;
const TRACK_TIMEOUT_MS = 15_000;
const LOOKUP_TIMEOUT_MS = 25_000;
/**
 * The tracking call's quota of 20 calls a minute is kept by each of several backends and shared with every visitor of
 * the site. A refusal's `Retry-After` names the window of the backend that refused, which jumps by tens of seconds
 * between calls a few seconds apart, while another backend often has room, and a try succeeds only now and then: a
 * refused call is replayed every `QUOTA_PAUSE_MS`, and `WAIT_MARGIN_MS` after each wait PostNL named ends, while a
 * try still fits before the lookup's deadline with `REQUEST_RESERVE_MS` for the request itself.
 */
const QUOTA_PAUSE_MS = 2_000;
const MIN_QUOTA_PAUSE_MS = 1_000;
const WAIT_MARGIN_MS = 250;
const REQUEST_RESERVE_MS = 1_500;
/**
 * A tracking call refused on at least `TRACKING_TRIES` tries met the quota full on each backend it reached. No call
 * goes out after it until the soonest `Retry-After` its tries were given that has not passed, 2 s when all have,
 * `QUOTA_REST_MS` when none was given, and at most `QUOTA_REST_MAX_MS`.
 */
const TRACKING_TRIES = 5;
const QUOTA_REST_MS = 30_000;
const QUOTA_REST_MAX_MS = 60_000;
/** The time a lookup that waited for its turn or the rest keeps for its own calls. */
const TURN_RESERVE_MS = 3_000;
const MAX_TOKEN_LENGTH = 16_384;
// Visitor tokens last a day (`expires_in: 86400`); one is renewed this long before it expires.
const MAX_TOKEN_LIFETIME_MS = 86_400_000;
const TOKEN_RENEWAL_MARGIN_MS = 5 * 60_000;
// A barcode PostNL holds no shipment under. "Incorrect" says the same only for a
// fifteen-character 3S barcode with a four-letter customer code, the layout the endpoint
// reads: there it marks a code PostNL did not issue, such as DHL eCommerce's. The endpoint
// calls every thirteen- and fourteen-character 3S barcode incorrect, PostNL's own Parcel EU ones included:
// it says nothing about those, and only the domestic tracker can show them.
const NOT_FOUND_MESSAGE = /barcode was not found/i;
const INCORRECT_MESSAGE = /barcode was incorrect/i;
const READABLE_3S = /^3S[A-Z]{4}\d{9}$/;
// Sending's own shipment number, which Spring's portal gives a parcel Sending delivers in mainland Spain beside its barcode.
const SENDING_NUMBER = /^78\d{10}$/;
// Spring's barcodes for Spain. The tracker holds those that cross PostNL's network, not those Spring's own hub hands
// to the delivering carrier, which only Spring's portal shows: "not found" there says nothing about the parcel.
// Such a barcode starts with Sending's number for the parcel, twelve digits, and the label adds ten.
const SPRING_SPAIN = /^78\d{20}$/;
/** The hand-over a barcode for Spain names by itself: Sending, under the barcode's first twelve digits. */
const sendingNumber = (number: string): string | undefined => SPRING_SPAIN.test(number) ? number.slice(0, 12) : undefined;
// The 3S barcodes the domestic tracker may hold, and the Dutch postcode it takes them with.
const THREE_S = /^(?:(?=.{13}$|.{15}$)3S[A-Z]{1,4}\d+|3S[A-Z]{4}\d{8})$/;
/** The numbers the domestic tracker holds: PostNL's 3S barcodes, and the S10 number of a postal item PostNL delivers. */
function domesticNumber(number: string): boolean {
  return THREE_S.test(number) || isValidS10TrackingNumber(number);
}
/** The numbers only the domestic tracker can hold: a 3S barcode, or PostNL's own S10 number for an item posted at its counters. */
function postedInTheNetherlands(number: string): boolean {
  return THREE_S.test(number) || (number.endsWith('NL') && isValidS10TrackingNumber(number));
}
const DUTCH_POSTCODE = /^([1-9]\d{3}) ?([A-Z]{2})$/;
// A postcode abroad, as the tracking page sends it: the page splits its key on hyphens.
const FOREIGN_POSTCODE = /^[A-Z0-9]{2,10}$/;
const DOMESTIC_MESSAGE = 'PostNL shows a parcel posted in the Netherlands only with its delivery postcode';
// PostNL's own records (the pre-advice, the shipper's data) name no country and
// keep Amsterdam time. See this folder's README for the evidence.
const HOME_ZONE = 'Europe/Amsterdam';
// Except the label's creation and the processing record without a country,
// which keep UTC.
const UTC_RECORDS = new Set(['2001', '3033']);

/** The zone of one of PostNL's own records, which name no country, by its code. */
export function postnlRecordZone(code: string | undefined): string {
  return UTC_RECORDS.has(code ?? '') ? 'UTC' : HOME_ZONE;
}
// Customs and bagging records carry seven fraction digits and a real "Z", but for two customs stamps (`postnlCustomsZone`).
const PRECISE_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{4,7}Z$/;

function siteHeaders(userAgent: string): Record<string, string> {
  return {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'User-Agent': userAgent,
    'Content-Type': 'application/json',
    Origin: 'https://postnl.post',
    Referer: 'https://postnl.post/',
  };
}

function record(value: unknown): JsonObject {
  return isRecord(value) ? value : {};
}

function recordArray(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function comparableIdentifier(value: unknown): string {
  return text(value).trim().toLocaleUpperCase('en-US');
}

/** The event's numeric `status`, PostNL's code for the scan. */
function eventCode(value: unknown): string | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? String(value) : undefined;
  return /^\d{1,8}$/.test(text(value).trim()) ? text(value).trim() : undefined;
}

/** A wall clock read in `zone`, refusing DST gap shifts and repeated clocks rather than choosing an offset. */
function wallInZone(wall: string, zone: string): ParsedTime | null {
  const parsed = firstOccurrence(DateTime.fromISO(wall, { zone }));
  if (!parsed.isValid || parsed.toISO({ includeOffset: false }) !== wall || parsed.getPossibleOffsets().length !== 1) return null;
  const iso = parsed.toISO({ suppressMilliseconds: true });
  return iso ? { iso, timestamp: parsed.toMillis() } : null;
}

type ScanClock = FeedClock & { local_time?: string; provider_time_text?: string };

/**
 * `datetime_local` is the scan's local time although PostNL appends "Z": a
 * Swiss scan at 09:15 local arrives as "09:15Z". Each scan names its country,
 * except PostNL's own records: their Amsterdam (or UTC) reading is a guess,
 * kept only where it fits among the dated scans around it.
 */
function scanClock(event: JsonObject): ScanClock {
  const raw = text(event.datetime_local).trim().slice(0, 64);
  if (!raw) return {};
  if (PRECISE_UTC.test(raw)) {
    const digits = raw.slice(0, 23);
    const customs = postnlCustomsZone(text(event.status_description), digits) === HOME_ZONE ? wallInZone(digits, HOME_ZONE) : null;
    return { known: customs ?? explicitOffsetTime(raw), provider_time_text: raw };
  }
  // The observed local-clock quirk uses Z. An unexpected nonzero offset
  // cannot be converted to UTC digits and assigned a second country offset.
  const wall = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]00:?00)?$/.test(raw) ? mislabeledWallTime(raw) : null;
  if (!wall) return { provider_time_text: raw };
  const local = { local_time: wall.replace(/\.000$/, '') };
  const country = text(event.country_code).trim() || text(event.country_name).trim();
  if (!country) return { ...local, guesses: [wallInZone(wall, postnlRecordZone(eventCode(event.status)))] };
  // La Poste writes its own scans in Réunion on Paris's clock; the consignment's arrival (135) is on the island's.
  if (countryCode(country) === 'RE' && eventCode(event.status) !== '135') {
    const paris = wallInZone(wall, 'Europe/Paris');
    const iso = paris && DateTime.fromMillis(paris.timestamp, { zone: 'Indian/Reunion' }).toISO({ suppressMilliseconds: true });
    return iso ? { ...local, known: { iso, timestamp: paris.timestamp } } : local;
  }
  const zone = countryTimeZone(country);
  // A country alone cannot distinguish mainland clocks from island clocks.
  return zone && !['Europe/Madrid', 'Europe/Lisbon'].includes(zone) ? { ...local, known: wallInZone(wall, zone) } : local;
}

/** The customs scans and the release from customs, by the codes of the international tracker (31, 34, 38) and the domestic one (X03, X04). */
const IN_CUSTOMS = new Set(['31', '34', 'X03']);
const CUSTOMS_RELEASE = new Set(['38', 'X04']);

/**
 * The scans, newest first, with a release from customs after the customs scan of the same second: the post abroad can
 * send both at once, and the trackers list them in any order.
 */
function releasesLast(scans: readonly JsonObject[], code: (scan: JsonObject) => string, at: (scan: JsonObject) => string | number): JsonObject[] {
  const ordered = [...scans];
  for (let index = 1; index < ordered.length; index += 1) {
    if (!CUSTOMS_RELEASE.has(code(ordered[index]!))) continue;
    let top = index;
    while (top > 0 && at(ordered[top - 1]!) === at(ordered[index]!)) top -= 1;
    if (ordered.slice(top, index).some((scan) => IN_CUSTOMS.has(code(scan)))) ordered.splice(top, 0, ...ordered.splice(index, 1));
  }
  return ordered;
}

/** The digits a stamp is written in, without its offset label. */
function writtenWall(raw: string): string | null {
  const labelled = DateTime.fromISO(raw, { setZone: true });
  return labelled.isValid ? labelled.toISO({ includeOffset: false }) : null;
}

type ObservationClock = { time: ParsedTime | null } & Pick<CarrierEvent, 'local_time' | 'time_zone' | 'time_zone_basis'>;

/**
 * A stamp's instant on the destination's wall clock, whose digits it is written in whatever offset PostNL labels it
 * with: on the country's zone when it keeps one (`postnlDestinationZone`), else the wall clock alone. Null for the
 * Netherlands, and for Spain, whose mainland keeps Amsterdam's clock: there the label stands.
 */
function destinationClock(stamp: string, destination: string): ObservationClock | null {
  const wall = destination === 'NL' || destination === 'ES' ? null : writtenWall(stamp);
  if (!wall) return null;
  const local_time = wall.replace(/\.000$/, '');
  const zone = postnlDestinationZone(destination);
  if (!zone) return { time: null, local_time };
  const time = wallInZone(wall, zone);
  return time ? { time, local_time, time_zone: zone, time_zone_basis: 'destination' } : { time: null, local_time };
}

/**
 * A domestic observation's instant. Two kinds carry another clock than the +01:00 or +02:00 PostNL labels them with. Its
 * export record (X01) is written in UTC digits: the destination posts state the export at those digits in UTC, an hour
 * after the label. The destination's own scans, from the arrival there to the delivery, are written on its wall clock
 * (`destinationClock`): PostNL's international tracker dates the delivery at the same digits on the destination's zone.
 */
function observationClock(observation: JsonObject, destination: string): ObservationClock {
  const stated = explicitOffsetTime(observation.observationDate);
  const code = text(observation.observationCode).trim().toUpperCase();
  const stamp = text(observation.observationDate).trim();
  if (stated && DESTINATION_CLOCK_CODE.test(code) && !/\breturn(?:ed)?\b/i.test(text(observation.description))) return destinationClock(stamp, destination) ?? { time: stated };
  const wall = stated && code === 'X01' ? writtenWall(stamp) : null;
  const time = wall ? wallInZone(wall, 'UTC') : null;
  return time ? { time, local_time: wall!.replace(/\.000$/, ''), time_zone: 'UTC', time_zone_basis: 'carrier' } : { time: stated };
}

/**
 * The codes of the destination's scans: its arrival, customs, release and pickup point (X02 to X05), its sorting centres
 * and delivery office (X07, X08, X52), its rounds (Y) and its deliveries (Z). The crossing of the border (X19) and the
 * announcement (X09) are PostNL's own and keep the label, as does a return, whose scans are not the destination's.
 */
const DESTINATION_CLOCK_CODE = /^(?:X0[234578]|X52|[YZ]\d{2})$/;

/** Projects one `tracking-items` payload. Pure: the offline tests target this. */
export function parsePostNLTrackingResponse(value: unknown, trackingNumber: string, readAt = new Date()): CarrierResult {
  const payload = record(value);
  const rawItems = record(payload.data).items;
  if (!Array.isArray(rawItems)) {
    throw new SchemaError(PROVIDER, 'PostNL returned an invalid tracking response');
  }
  const items = recordArray(rawItems);
  if (items.length !== rawItems.length) {
    throw new SchemaError(PROVIDER, 'PostNL returned an invalid shipment entry');
  }
  if (items.length === 0) throw new SchemaError(PROVIDER, 'PostNL did not return a shipment entry');
  const requested = comparableIdentifier(trackingNumber);
  const identified = items.filter((candidate) => comparableIdentifier(candidate.item));
  if (identified.length === 0) {
    throw new SchemaError(PROVIDER, 'PostNL did not return a shipment identifier');
  }
  const matches = identified.filter((candidate) => comparableIdentifier(candidate.item) === requested);
  if (matches.length !== 1) throw new SchemaError(PROVIDER, 'PostNL returned a different or ambiguous shipment');
  const item = matches[0]!;
  if (!Array.isArray(item.events)) {
    throw new SchemaError(PROVIDER, 'PostNL returned invalid tracking history');
  }
  const rawEvents = releasesLast(recordArray(item.events), (event) => eventCode(event.status) ?? '', (event) => text(event.datetime_local));
  if (rawEvents.length !== item.events.length) {
    throw new SchemaError(PROVIDER, 'PostNL returned an invalid tracking event');
  }
  if (rawEvents.length > 500) throw new SchemaError(PROVIDER, 'PostNL returned excessive tracking history');
  const message = text(item.message);
  const unread = INCORRECT_MESSAGE.test(message) && !READABLE_3S.test(requested);
  if (rawEvents.length === 0 && ((NOT_FOUND_MESSAGE.test(message) && postedInTheNetherlands(requested)) || (unread && THREE_S.test(requested)))) {
    // A 3S barcode sent within the Netherlands is only on the domestic tracker, and so is any the endpoint cannot read. So
    // is an item posted at PostNL's counters for abroad, under PostNL's own S10 number.
    throw new InputRequiredError(PROVIDER, 'postcode', DOMESTIC_MESSAGE);
  }
  const sending = sendingNumber(requested);
  if (rawEvents.length === 0 && NOT_FOUND_MESSAGE.test(message) && sending) {
    throw new NoHistoryError(PROVIDER, 'PostNL does not list every parcel Spring sends to Spain',
      { reason: 'tracker_not_listed', deliveryCarrier: 'sending', deliveryTrackingNumber: sending });
  }
  if (rawEvents.length === 0 && (NOT_FOUND_MESSAGE.test(message) || (INCORRECT_MESSAGE.test(message) && READABLE_3S.test(requested)))) {
    // The rest of `message` can carry provider prose; only the recognized
    // phrase is used, and none of it reaches the error.
    throw new NotFoundError(PROVIDER);
  }
  // PostNL lists mail from abroad it does not hold yet the same way: an answer about the item, without scans.
  // It lists Sending's twelve digits from 78 so too, and only Sending's tracker holds their scans.
  if (rawEvents.length === 0) {
    throw new NoHistoryError(PROVIDER, unread ? 'PostNL\'s tracker does not read this barcode' : 'PostNL lists the item without scans',
      { reason: unread ? 'tracker_not_listed' : 'listed', ...(sending || SENDING_NUMBER.test(requested) ? { deliveryCarrier: 'sending' } : {}),
        ...(sending ? { deliveryTrackingNumber: sending } : {}) });
  }
  const clocks = rawEvents.slice(0, 100).map(scanClock);
  const times = settleGuessedClocks(clocks, readAt.getTime());
  const read = rawEvents.slice(0, 100).map((event) => postNLStatus(event.category, event.status_description, eventCode(event.status)));
  // An acceptance after a scan that moved the parcel, such as PostNL's acceptance centre taking in a parcel flown in
  // from abroad and collected at the airport, hands it on to the last mile: in transit, not a step back. So is a
  // pre-advice or Preparing status after Spring's hub processed the item (3179): the item readied to leave there.
  const staged = read.map((classified, index): ClassifiedStatus | undefined => {
    const at = times[index]?.timestamp;
    const beforePostNL = BEFORE_POSTNL.has(categoryKey(rawEvents[index]!.category)) && classified?.stage === 'registered';
    if (!(classified?.stage === 'accepted' || beforePostNL) || at === undefined) return classified;
    const moved = read.some((other, otherIndex) => other !== undefined && MOVED.has(other.stage)
      && (times[otherIndex]?.timestamp ?? Number.POSITIVE_INFINITY) < at);
    return moved ? { status: 'in_transit', stage: 'in_transit' } : classified;
  });
  const events = rawEvents.slice(0, 100).map((event, index): CarrierEvent => {
    const code = eventCode(event.status);
    const classified = staged[index];
    const { local_time, provider_time_text } = clocks[index]!;
    return {
      ...(times[index] ? { time: times[index].iso } : local_time ? { local_time } : provider_time_text ? { provider_time_text } : {}),
      location: (text(event.country_name) || text(event.country_code)).slice(0, 200),
      description: (text(event.status_description) || text(event.category)).slice(0, 500),
      ...(code ? { provider_code: postNLCode(code, event.category) } : {}),
      ...(classified ? { stage: classified.stage } : {}),
      ...(postNLReturning(event.status_description) ? { return_state: 'under_way' as const } : {}),
    };
  });
  // Once PostNL has an item sent back, its scans carry it to its shipper, and a delivery there is the return's.
  readReturnLeg(events, (event) => event.return_state === 'under_way');
  const latest = rawEvents[0] ?? {};
  const category = text(latest.category);
  const stage = events[0]?.stage as Stage | undefined;
  const classified = stage && stage !== staged[0]?.stage ? { status: languageStageStatus(stage), stage } : staged[0];
  const deliveredAt = classified?.status === 'delivered' ? events[0]?.time : null;
  const destination = text(item.destination_code).trim().toUpperCase();
  return {
    status: classified?.status ?? 'unknown',
    ...(classified ? { current_stage: classified.stage } : {}),
    last_status_text: (text(latest.status_description) || category).slice(0, 500),
    last_update: events[0]?.time || null,
    ...(events[0]?.local_time ? { last_update_local: events[0].local_time } : {}),
    expected_delivery: null,
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    ...(sending ? { delivery_carrier: 'sending', delivery_tracking_number: sending } : {}),
    events,
  };
}

/** A description as PostNL's domestic tracker writes it, without its stray spaces. */
function domesticText(value: unknown): string {
  return text(value).replace(/\s+/g, ' ').trim().slice(0, 500);
}

/**
 * The delivery estimate in the domestic reply's `eta`: a slot (`Specific`, start and end with
 * offsets), a day (`WholeDay`) or days (`MultipleDaySpan`, from the first day's midnight to the
 * last day's 23:59:59), read by their days as PostNL's calendar writes them. Other types with a
 * start or an end go to `unread_estimates` with their type, start and end; `Unknown` comes without either. `minutesOverdue` is
 * the time since the slot's end when PostNL answers (34 at 14:09Z for a slot that ended at 13:35Z,
 * the driver still on the way), so it says nothing the slot does not; beside another type it is
 * unread.
 */
function domesticEstimate(collo: JsonObject): { estimate: WindowEstimate; unread: Pick<CarrierResult, 'unread_estimates' | 'unread_estimate_values'> } {
  const eta = record(collo.eta);
  const kind = text(eta.type).trim();
  const day = (value: unknown) => text(value).trim().slice(0, 10);
  const estimate = kind === 'Specific' ? windowEstimate(eta.start, eta.end)
    : kind === 'WholeDay' ? windowEstimate(null, eta.start)
      : kind === 'MultipleDaySpan' ? windowEstimate(day(eta.start), day(eta.end)) : { expected_delivery: null };
  // `Unknown` without a start or an end holds no estimate.
  const dated = [eta.start, eta.end].some((value) => text(value).trim());
  const unread = !estimate.expected_delivery && dated;
  return { estimate, unread: unreadEstimates({ ...(unread ? { eta: collo.eta, 'eta.type': eta.type, 'eta.start': eta.start, 'eta.end': eta.end } : {}),
    'eta.minutesOverdue': estimate.expected_delivery ? null : eta.minutesOverdue }) };
}

/** An observation's instant, for ordering: its timestamp, or the oldest possible without a stated offset. */
function observedAt(observation: JsonObject): number {
  return explicitOffsetTime(observation.observationDate)?.timestamp ?? Number.NEGATIVE_INFINITY;
}

/**
 * The domestic reply's observations, newest first, with those it lists only under
 * `analyticsInfo.allObservations`, oldest first: the reply's own list keeps a few, and leaves out
 * the crossing of the border of a parcel bound abroad, its weighing at the exchange office, a second
 * receipt and the delivery itself. An analytics list of another shape is not read. The notes on
 * whether the delivery can still be changed are left out.
 */
function domesticObservations(collo: JsonObject, observations: readonly JsonObject[]): JsonObject[] {
  const all = record(collo.analyticsInfo).allObservations;
  const listed = Array.isArray(all) && all.length <= 500 && all.every(isRecord) ? [...all].reverse() : [];
  const seen = new Set<string>();
  const once = [...observations, ...listed].filter((observation) => {
    const description = domesticText(observation.description);
    const at = observedAt(observation);
    const key = JSON.stringify([text(observation.observationCode).trim(), at > Number.NEGATIVE_INFINITY ? at : text(observation.observationDate).trim(), description]);
    if (seen.has(key)) return false;
    seen.add(key);
    return !postNLDomesticNotice(description);
  });
  return releasesLast(once.sort((a, b) => Math.sign(observedAt(b) - observedAt(a)) || 0),
    (observation) => text(observation.observationCode).trim().toUpperCase(), observedAt);
}

/** The fields of the domestic reply that hold whichever tracker has the newer scan. */
const DOMESTIC_DETAILS = ['receiver_name', 'receiver_address', 'sender_name', 'weight_kg', 'dimensions_text'] as const;

/** An address as PostNL's page shows it: the street with the house number and its suffix, then the postcode and town. */
function shownAddress(address: JsonObject): string[] {
  const [street, number, suffix, postcode, town] = ['street', 'houseNumber', 'houseNumberSuffix', 'postalCode', 'town']
    .map((key) => domesticText(typeof address[key] === 'number' ? String(address[key]) : address[key]));
  return [[street, street && number].filter(Boolean).join(' ') + (street && number && suffix ? `-${suffix}` : ''),
    [postcode, town].filter(Boolean).join(' ')].filter(Boolean);
}

/**
 * Whom the domestic reply names as the recipient, by person or else company, with their address, the shop or person
 * the parcel comes from, and what PostNL measured: grams and millimetres.
 */
function domesticDetails(collo: JsonObject): Pick<CarrierResult, (typeof DOMESTIC_DETAILS)[number]> {
  const recipient = record(collo.recipient);
  const names = record(recipient.names);
  const sender = record(record(collo.sender).names);
  const name = domesticText(names.personName) || domesticText(names.companyName);
  const from = domesticText(sender.companyName) || domesticText(sender.personName);
  const lines = shownAddress(record(recipient.address));
  const size = record(record(collo.details).dimensions);
  const measured = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  const grams = measured(size.weight);
  const sides = [size.depth, size.width, size.height].map(measured);
  return {
    ...(name ? { receiver_name: name } : {}), ...(lines.length ? { receiver_address: lines.join('\n') } : {}),
    ...(from ? { sender_name: from } : {}), ...(grams === null ? {} : { weight_kg: grams / 1000 }),
    ...(sides.every((side) => side !== null) ? { dimensions_text: `${sides.map((side) => side / 10).join(' × ')} cm` } : {}),
  };
}

/**
 * The PostNL point or parcel locker the reply names: its name, then its address. Its opening hours and
 * coordinates are not read.
 */
function retailPoint(collo: JsonObject): string {
  const point = record(collo.retailDeliveryLocation);
  const name = domesticText(point.locationName);
  return [name, ...shownAddress(record(point.address))].filter(Boolean).join('\n');
}

/**
 * Projects one domestic tracker reply, keyed by barcode under `colli`. Its
 * observations can leave the delivery out: `isDelivered` says it happened and
 * `deliveryDate`, when present, when, which is also the instant of the
 * observation that reports it when there is one. The estimate holds until
 * delivery, a pick-up point or a return. The recipient, the sender's name, the
 * weight and the size come with it, and the point the parcel waits at or was
 * collected from. Pure: the offline tests target this.
 */
export function parsePostNLDomesticResponse(value: unknown, trackingNumber: string, destination = 'NL'): CarrierResult {
  const colli = record(value).colli;
  if (!isRecord(colli)) throw new SchemaError(PROVIDER, 'PostNL returned an invalid domestic tracking response');
  const entries = Object.values(colli);
  // The tracker answers an unknown barcode and a wrong postcode alike.
  if (entries.length === 0) {
    throw new IndeterminateError(PROVIDER, 'PostNL found no parcel for that barcode and postcode', { reason: 'portal_not_found' });
  }
  const requested = comparableIdentifier(trackingNumber);
  const matches = entries.filter((entry) => isRecord(entry) && comparableIdentifier(entry.barcode) === requested);
  if (matches.length !== 1) throw new SchemaError(PROVIDER, 'PostNL returned a different or ambiguous shipment');
  const collo = matches[0] as JsonObject;
  const rawObservations = collo.observations ?? [];
  if (!Array.isArray(rawObservations)) throw new SchemaError(PROVIDER, 'PostNL returned invalid tracking history');
  const observations = recordArray(rawObservations);
  if (observations.length !== rawObservations.length) throw new SchemaError(PROVIDER, 'PostNL returned an invalid tracking event');
  if (observations.length > 500) throw new SchemaError(PROVIDER, 'PostNL returned excessive tracking history');
  const phase = record(collo.statusPhase);
  const phaseMessage = domesticText(phase.message);
  const scans = domesticObservations(collo, observations).slice(0, 100).map((observation) => {
    const description = domesticText(observation.description);
    const mapped = postNLDomesticStage(description);
    const classified: ClassifiedWording | null = mapped ? { stage: mapped, source: 'carrier_map' }
      : description ? classifyWording(description, 'in_transit') : null;
    const { time, ...zoned } = observationClock(observation, destination);
    // A scan with a wall clock alone is ordered, and matched with the delivery, by the instant of its label.
    const labelled = explicitOffsetTime(observation.observationDate)?.timestamp;
    return { observation, description, time, zoned, labelled, at: time?.timestamp ?? labelled, classified: classified?.source === 'none' ? null : classified };
  });
  // PostNL can receive the parcel again a day later, after its first receipt or a self-service drop-off and a notice
  // that reads in transit: a later receipt is a movement in its network, not a step back.
  for (const scan of scans) {
    const { at } = scan;
    if (scan.classified?.stage !== 'accepted' || at === undefined) continue;
    if (scans.some((other) => other.classified?.stage === 'accepted' && other.at !== undefined && other.at < at)) {
      scan.classified = { stage: 'in_transit', source: 'carrier_map' };
    }
  }
  const delivered = collo.isDelivered === true;
  const deliveryDate = delivered ? explicitOffsetTime(collo.deliveryDate) : null;
  let deliveredAt = deliveryDate;
  const { estimate, unread } = domesticEstimate(collo);
  // The delivery, when dated, ends the observations: the one at its instant that reads as a delivery, or the only one
  // there, reports it, on its own clock; otherwise it is added, on the clock of a delivery there.
  if (deliveryDate) {
    const atDelivery = scans.filter((scan) => scan.labelled === deliveryDate.timestamp);
    let reported = atDelivery.find((scan) => scan.classified?.stage === 'delivered') ?? (atDelivery.length === 1 ? atDelivery[0] : undefined);
    if (reported) reported.classified = { stage: 'delivered', source: 'carrier_map' };
    else {
      const { time, ...zoned } = destinationClock(text(collo.deliveryDate).trim(), destination) ?? { time: deliveryDate };
      reported = { observation: {}, description: phaseMessage || 'Delivered', time, zoned, labelled: deliveryDate.timestamp,
        at: time?.timestamp ?? deliveryDate.timestamp, classified: { stage: 'delivered', source: 'carrier_map' } };
      scans.unshift(reported);
    }
    deliveredAt = reported.time;
  }
  const newest = (list: typeof scans) => list.reduce<(typeof scans)[number] | undefined>((held, scan) => (
    !held || (scan.at !== undefined && (held.at === undefined || scan.at > held.at)) ? scan : held), undefined);
  const latest = newest(scans);
  if (!latest) {
    // An announced parcel PostNL has not received yet has no observations.
    if (phase.index !== 0 || !phaseMessage) throw new NoHistoryError(PROVIDER, 'PostNL lists the parcel without scans', { reason: 'listed' });
    return {
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: phaseMessage, last_update: null, ...estimate, ...unread, ...domesticDetails(collo), summary_only: true, events: [],
    };
  }
  const events = scans.map(({ observation, description, time, zoned, classified }): CarrierEvent => {
    const raw = text(observation.observationDate).trim().slice(0, 64);
    const code = text(observation.observationCode).trim();
    return {
      ...(time ? { time: time.iso, ...zoned } : zoned.local_time ? { local_time: zoned.local_time } : raw ? { provider_time_text: raw } : {}),
      description,
      ...(/^[A-Z0-9]{1,8}$/i.test(code) ? { provider_code: code } : {}),
      ...(classified ? { stage: classified.stage, stage_source: classified.source } : {}),
    };
  });
  // `isDelivered` decides: the phase already reads delivered while a parcel waits at a pick-up point. A reminder of a
  // parcel waiting in a locker, and a notice that names no step, keep the stage of the scan before them.
  const standing = newest(scans.filter((scan) => !postNLLockerReminder(scan.description) && !postNLDomesticNote(scan.description))) ?? latest;
  const current: ClassifiedWording | null = delivered ? { stage: 'delivered', source: 'carrier_map' } : standing.classified;
  const settled = delivered || collo.isAtRetailLocation === true
    || (current !== null && ['delivered', 'ready_for_pickup', 'returned'].includes(current.stage));
  // PostNL names the point from the moment the parcel is sent there, and still after its delivery.
  const point = current?.stage === 'ready_for_pickup' || (delivered && collo.isPickedUpAtRetailLocation === true) ? retailPoint(collo) : '';
  return {
    status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: (delivered && phaseMessage) || latest.description || null,
    last_update: latest.time?.iso ?? null,
    ...(!latest.time && latest.zoned.local_time ? { last_update_local: latest.zoned.local_time } : {}),
    // The tracker answers only for the country the parcel goes to.
    ...(/^[A-Z]{2}$/.test(destination) && destination !== 'NL' ? { destination_country: destination } : {}),
    ...(settled ? { expected_delivery: null } : { ...estimate, ...unread }),
    ...(deliveredAt ? { delivered_at: deliveredAt.iso } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...domesticDetails(collo),
    events,
  };
}

/** A scan's instant, for ordering: its wall clock's digits as UTC when no offset is stated or settled, unknown without either. */
function scannedAt(event: CarrierEvent): number | undefined {
  const at = event.time ? Date.parse(event.time) : event.local_time ? Date.parse(`${event.local_time}Z`) : Number.NaN;
  return Number.isFinite(at) ? at : undefined;
}

/**
 * The domestic tracker's answer with the international tracker's scans beside it, newest first. An item PostNL issued
 * the S10 number of, or a 3S parcel bound abroad, is on both: the international tracker has its way to PostNL and
 * abroad, the domestic one its handling in PostNL's network with the delivery and its estimate. Each scan is kept as its tracker gives it, except a
 * domestic receipt after an international scan that moved the item: PostNL taking in an item flown in, not a step back.
 * The summary is the domestic one's unless the international tracker has the newer scan; the estimate stays the
 * domestic tracker's, which alone has one, while the item is not delivered.
 */
export function mergePostNLTrackers(domestic: CarrierResult, international: CarrierResult): CarrierResult {
  const abroad = international.events ?? [];
  const movedAt = Math.min(...abroad.flatMap((event) => (event.stage && (MOVED as ReadonlySet<string>).has(event.stage) ? [scannedAt(event) ?? Number.POSITIVE_INFINITY] : [])));
  const handedOn = (event: CarrierEvent) => event.stage === 'accepted' && movedAt < (scannedAt(event) ?? Number.NEGATIVE_INFINITY);
  const home = (domestic.events ?? []).map((event): CarrierEvent => (
    handedOn(event) ? { ...event, stage: 'in_transit', stage_source: 'carrier_map' } : event));
  const newest = (events: readonly CarrierEvent[]) => Math.max(Number.NEGATIVE_INFINITY, ...events.flatMap((event) => scannedAt(event) ?? []));
  const events = [...home, ...abroad]
    .map((event, index) => ({ event, index, at: scannedAt(event) ?? Number.NEGATIVE_INFINITY }))
    .sort((a, b) => b.at - a.at || a.index - b.index)
    .map(({ event }) => event);
  const { destination_country } = international;
  if (domestic.status !== 'delivered' && newest(abroad) > newest(home)) {
    const delivered = international.status === 'delivered';
    const { expected_delivery, expected_delivery_from, unread_estimates, unread_estimate_values, pickup_point } = domestic;
    return {
      ...international,
      // The point only the domestic tracker names, while the item still waits there or once it was collected.
      ...(pickup_point && ['ready_for_pickup', 'delivered'].includes(international.current_stage ?? '') ? { pickup_point } : {}),
      ...Object.fromEntries(DOMESTIC_DETAILS.flatMap((field) => (domestic[field] ? [[field, domestic[field]]] : []))),
      ...(delivered ? {} : {
        expected_delivery: expected_delivery ?? null,
        ...(expected_delivery_from ? { expected_delivery_from } : {}),
        ...(unread_estimates ? { unread_estimates } : {}),
        ...(unread_estimate_values ? { unread_estimate_values } : {}),
      }),
      events,
    };
  }
  // The domestic summary reads its newest scan: a receipt read as a handover here is in transit there too.
  const latest = home.find((event) => scannedAt(event) === newest(home));
  const handed = domestic.current_stage === 'accepted' && latest?.stage === 'in_transit';
  return {
    ...domestic,
    ...(handed ? { status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' } : {}),
    ...(destination_country ? { destination_country } : {}),
    events,
  };
}

/**
 * PostNL's refusal of a request for being too many, with the number of tries the call made, how long they took and the
 * wait it asked for in its wording, so a host's log shows how often replays meet it and whether waiting longer would
 * have served the lookup.
 */
function rateLimited(error: UpstreamHttpError, tries: number, elapsedMs?: number): RateLimitedError {
  const wait = error.retryAfterMs === undefined ? 'without saying how long to wait'
    : `asking to wait ${Math.round(error.retryAfterMs / 1000)} s`;
  const attempt = tries <= 1 ? ' on the first try'
    : ` on each of ${tries} tries${elapsedMs === undefined ? '' : ` over ${Math.round(elapsedMs / 1000)} s`}`;
  return new RateLimitedError(PROVIDER, error.retryAfterMs,
    `${error.provider} refused the request with HTTP 429${tries > 0 ? attempt : ''}, ${wait}`, { cause: error, status: 429 });
}

/** Whether the caller, rather than the lookup's deadline, ended `signal`. */
function cancelled(signal: AbortSignal): boolean {
  const reason: unknown = signal.reason;
  return signal.aborted && !(reason instanceof DOMException && reason.name === 'TimeoutError');
}

/** The wait a refusal names: its `Retry-After`, or else the end of the window `x-rate-limit-reset` gives as a date. */
function quotaWaitOf(headers: Headers): number | undefined {
  const reset = headers.get('x-rate-limit-reset')?.trim();
  return retryAfterMs(headers.get('retry-after')) ?? (reset && !/^\d+$/.test(reset) ? retryAfterMs(reset) : undefined);
}

/** A fetcher that counts the requests it makes, so a refusal can say which try met it. */
function counting(fetcher: typeof fetch | undefined): { fetcher: typeof fetch; tries: () => number } {
  let tries = 0;
  return {
    fetcher: (input, init) => {
      tries += 1;
      return (fetcher ?? fetch)(input, init);
    },
    tries: () => tries,
  };
}

/** Postcodes whose layout a single country writes, so it names its country whatever came with it. */
const OWN_LAYOUTS: readonly (readonly [country: string, layout: RegExp])[] = [['NL', DUTCH_POSTCODE], ['PT', /^\d{4}-\d{3}$/]];
/** How many digits the postcode has in the countries near PostNL that write digits alone. */
const POSTCODE_DIGITS: Readonly<Record<string, number>> = {
  AT: 4, BE: 4, BG: 4, CH: 4, CY: 4, CZ: 5, DE: 5, DK: 4, EE: 5, ES: 5, FI: 5, FR: 5, GR: 5, HR: 5, HU: 4, IT: 5, NO: 4, PL: 5, PT: 7, RO: 6,
  SE: 5, SI: 4, SK: 5,
};

/**
 * The country and postcode the domestic tracker's key ends with: a Dutch postcode without its
 * space, or another country's without spaces or hyphens. A postcode that cannot be of the country
 * given with it goes with the one country that writes it that way, since PostNL answers a wrong
 * pair as it answers an unknown parcel. Null for one no country is known for.
 */
function domesticAddress(postcode: string, country: string): string | null {
  const own = OWN_LAYOUTS.find(([, layout]) => layout.test(postcode))?.[0];
  const from = own ?? (country || 'NL');
  const compact = postcode.replace(/[\s-]+/g, '');
  if (from === 'NL') return own ? `NL-${compact}` : null;
  const digits = POSTCODE_DIGITS[from];
  if (digits !== undefined && !(/^\d+$/.test(compact) && compact.length === digits)) return null;
  return /^[A-Z]{2}$/.test(from) && FOREIGN_POSTCODE.test(compact) ? `${from}-${compact}` : null;
}

/** The same failure without the request details fetchBounded attaches: the address holds the postcode. */
function withoutPostcode(error: unknown): unknown {
  if (error instanceof UpstreamHttpError) return new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
  if (error instanceof UpstreamNetworkError) return new UpstreamNetworkError(error.provider, error.cause);
  return error;
}

/**
 * PostNL's quota as one transport meets it: until when no tracking call goes out, and the turn of the lookup whose
 * calls go out now. The quota is shared with every visitor whatever their address, so the lookups that send through
 * one transport take turns, a call and its replays at a time, rather than replay into the same full minute; a call
 * every try of which was refused rests the others. A lookup that cannot wait for its turn or the rest within its time
 * fails as our own pacing (rate_limited, self_paced) with the wait, and sends nothing. A restart forgets it.
 */
interface PostNLQuota { restUntil: number; turn: Promise<void>; lookups: number }
const quotas = new WeakMap<object, PostNLQuota>();

/** Without a fetcher of its own, a lookup sends through the global fetch as it stands. */
function postNLQuota(fetcher: typeof fetch | undefined): PostNLQuota {
  const key = transportOf(fetcher) ?? globalThis.fetch;
  let quota = quotas.get(key);
  if (!quota) quotas.set(key, quota = { restUntil: 0, turn: Promise.resolve(), lookups: 0 });
  return quota;
}

function selfPaced(waitMs: number | undefined, message: string): RateLimitedError {
  return new RateLimitedError(PROVIDER, waitMs, message, { reason: 'self_paced' });
}

/** Whether `promise` settled before `ms` passed and `signal` ended. */
async function settledWithin(promise: Promise<unknown>, ms: number, signal: AbortSignal): Promise<boolean> {
  if (ms <= 0 || signal.aborted) return false;
  const timer = new AbortController();
  const stop = () => timer.abort();
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await Promise.race([promise.then(() => true, () => true), paused(ms, timer.signal).then(() => false)]);
  } finally {
    signal.removeEventListener('abort', stop);
    timer.abort();
  }
}

export class PostNLTracker {
  private readonly fetcher: typeof fetch | undefined;
  private readonly now: () => Date;
  private readonly headers: Record<string, string>;
  private readonly userAgent: string;
  private readonly recorder: StepRecorder;

  /**
   * The visitor token this tracker's lookups share until shortly before it
   * expires. Each lasts a day, and the token endpoint's quota of 20 a minute
   * is shared beyond one client.
   */
  private cachedToken: { value: string; expiresAt: number } | null = null;

  constructor(options: { fetcher?: typeof fetch; now?: () => Date; userAgent?: string; recorder?: StepRecorder } = {}) {
    this.fetcher = options.fetcher;
    this.now = options.now ?? (() => new Date());
    this.userAgent = userAgentOf(options.userAgent);
    this.headers = siteHeaders(this.userAgent);
    this.recorder = options.recorder ?? NOOP_RECORDER;
  }

  /** The shared visitor token, or a new one once it is close to expiring. */
  private async visitorToken(signal: AbortSignal, deadline: number): Promise<{ value: string; reused: boolean }> {
    const requestedAt = this.now().getTime();
    if (this.cachedToken && requestedAt < this.cachedToken.expiresAt) return { value: this.cachedToken.value, reused: true };
    this.cachedToken = null;
    const counted = counting(this.fetcher);
    const { bytes } = await fetchBounded(
      TOKEN_URL,
      { method: 'POST', headers: this.headers, body: '{}', signal },
      {
        provider: 'PostNL authentication',
        timeoutMs: TOKEN_TIMEOUT_MS,
        maxBytes: 50_000,
        retryTransient: true,
        deadline,
        fetcher: counted.fetcher,
      },
    ).catch((error: unknown) => {
      throw error instanceof UpstreamHttpError && error.status === 429 ? rateLimited(error, counted.tries()) : error;
    });
    const reply = record(parseJsonBytes(bytes, 'PostNL authentication'));
    const accessToken = text(reply.access_token);
    if (!accessToken || accessToken.length > MAX_TOKEN_LENGTH) {
      throw new SchemaError(PROVIDER, 'PostNL returned an invalid visitor token');
    }
    // A token without a plausible lifetime serves this lookup only.
    const lifetimeMs = typeof reply.expires_in === 'number' && Number.isFinite(reply.expires_in)
      ? Math.min(reply.expires_in * 1000, MAX_TOKEN_LIFETIME_MS) : 0;
    if (lifetimeMs > TOKEN_RENEWAL_MARGIN_MS) {
      this.cachedToken = { value: accessToken, expiresAt: requestedAt + lifetimeMs - TOKEN_RENEWAL_MARGIN_MS };
    }
    return { value: accessToken, reused: false };
  }

  /**
   * The tracking request. A token PostNL refuses with HTTP 401 is not kept. A refusal as too many is replayed every
   * `QUOTA_PAUSE_MS`, and just after each wait PostNL named ends, while a try still fits before `deadline`: the last
   * pause shortens to fit, down to `MIN_QUOTA_PAUSE_MS`. A replay that fails or runs into the deadline leaves the
   * refusal standing; a caller's cancellation is reported as such.
   */
  private async track(trackingNumber: string, accessToken: string, signal: AbortSignal, deadline: number): Promise<Uint8Array> {
    const counted = counting(this.fetcher);
    const startedAt = performance.now();
    /** When each wait PostNL named ends, on `Date.now()`'s clock. */
    const expiries: number[] = [];
    let refusal: UpstreamHttpError | undefined;
    const standing = (current: UpstreamHttpError): RateLimitedError => {
      if (cancelled(signal)) signal.throwIfAborted();
      if (counted.tries() >= TRACKING_TRIES) {
        const quota = postNLQuota(this.fetcher);
        const now = Date.now();
        const pending = expiries.filter((expiry) => expiry > now);
        const rest = pending.length ? Math.min(...pending) - now : expiries.length ? QUOTA_PAUSE_MS : QUOTA_REST_MS;
        quota.restUntil = Math.max(quota.restUntil, now + Math.min(QUOTA_REST_MAX_MS, Math.max(QUOTA_PAUSE_MS, rest)));
      }
      return rateLimited(current, counted.tries(), performance.now() - startedAt);
    };
    for (;;) {
      let reply: { response: Response; bytes: Uint8Array };
      try {
        reply = await fetchBounded(
          TRACK_URL,
          {
            method: 'POST',
            headers: { ...this.headers, Authorization: `Bearer ${accessToken}` },
            body: JSON.stringify({ items: [trackingNumber], language_code: 'en' }),
            signal,
          },
          {
            provider: 'PostNL tracking',
            // A replay ends before the lookup does, so the refusal it follows can still stand.
            timeoutMs: refusal ? Math.max(1, Math.min(TRACK_TIMEOUT_MS, Math.floor(deadline - performance.now() - 100))) : TRACK_TIMEOUT_MS,
            maxBytes: 1_000_000,
            retryTransient: counted.tries() === 0,
            allowHttpStatuses: [429],
            deadline,
            fetcher: counted.fetcher,
          },
        );
      } catch (error) {
        if (error instanceof UpstreamHttpError && error.status === 401 && this.cachedToken?.value === accessToken) this.cachedToken = null;
        if (refusal && !(error instanceof UpstreamHttpError && error.status === 401)) throw standing(refusal);
        throw error;
      }
      if (reply.response.status !== 429) return reply.bytes;
      refusal = new UpstreamHttpError('PostNL tracking', 429, quotaWaitOf(reply.response.headers));
      const now = Date.now();
      if (refusal.retryAfterMs !== undefined) expiries.push(now + refusal.retryAfterMs);
      const pending = expiries.filter((expiry) => expiry > now);
      const untilWaitEnds = pending.length ? Math.min(...pending) - now + WAIT_MARGIN_MS : Infinity;
      const pause = Math.min(QUOTA_PAUSE_MS, Math.max(MIN_QUOTA_PAUSE_MS, untilWaitEnds),
        deadline - REQUEST_RESERVE_MS - performance.now());
      if (pause < MIN_QUOTA_PAUSE_MS || !await paused(pause, signal)) throw standing(refusal);
    }
  }

  /** The domestic tracker's answer for a number and the country and postcode of its delivery address. */
  private async domestic(trackingNumber: string, address: string, signal: AbortSignal, timeoutMs: number, deadline: number): Promise<CarrierResult> {
    const key = `${encodeURIComponent(trackingNumber)}-${address}`;
    let bytes: Uint8Array;
    const counted = counting(this.fetcher);
    try {
      ({ bytes } = await fetchBounded(
        `${DOMESTIC_URL}/${key}?language=en`,
        { method: 'GET', headers: { Accept: 'application/json', 'Accept-Language': 'en-US,en;q=0.9', 'User-Agent': this.userAgent }, signal },
        { provider: 'PostNL domestic tracking', timeoutMs, maxBytes: 1_000_000, retryTransient: true, deadline, fetcher: counted.fetcher },
      ));
    } catch (error) {
      if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) {
        throw new TransportError(PROVIDER, 'PostNL domestic tracking is unavailable', { status: error.status });
      }
      const stripped = withoutPostcode(error);
      throw stripped instanceof UpstreamHttpError && stripped.status === 429 ? rateLimited(stripped, counted.tries()) : stripped;
    }
    signal.throwIfAborted();
    return parsePostNLDomesticResponse(parseJsonBytes(bytes, 'PostNL domestic tracking'), trackingNumber, address.slice(0, 2));
  }

  /** The international tracker's answer, with the visitor token it needs. */
  private async international(trackingNumber: string, signal: AbortSignal, deadline: number): Promise<CarrierResult> {
    const release = await this.turn(signal, deadline);
    try {
      const token = await this.visitorToken(signal, deadline);
      let bytes: Uint8Array;
      try {
        bytes = await this.track(trackingNumber, token.value, signal, deadline);
      } catch (error) {
        // A shared token PostNL no longer accepts is replaced once.
        if (!token.reused || !(error instanceof UpstreamHttpError) || error.status !== 401) throw error;
        bytes = await this.track(trackingNumber, (await this.visitorToken(signal, deadline)).value, signal, deadline);
      }
      signal.throwIfAborted();
      return parsePostNLTrackingResponse(parseJsonBytes(bytes, 'PostNL tracking'), trackingNumber, this.now());
    } catch (error) {
      if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) {
        throw new TransportError(PROVIDER, 'PostNL tracking endpoint is unavailable', { cause: error });
      }
      throw error;
    } finally {
      release();
    }
  }

  /**
   * This lookup's turn at PostNL's quota (`PostNLQuota`): once the lookups ahead have had theirs and any rest is over.
   * Gives the function that ends it.
   */
  private async turn(signal: AbortSignal, deadline: number): Promise<() => void> {
    const quota = postNLQuota(this.fetcher);
    const ahead = quota.turn;
    const waits = quota.lookups > 0;
    let resolve!: () => void;
    const mine = new Promise<void>((done) => { resolve = done; });
    quota.turn = ahead.then(() => mine);
    quota.lookups += 1;
    let ended = false;
    const release = () => {
      if (ended) return;
      ended = true;
      quota.lookups -= 1;
      resolve();
    };
    try {
      if (waits && !await settledWithin(ahead, deadline - performance.now() - TURN_RESERVE_MS, signal)) {
        signal.throwIfAborted();
        throw selfPaced(QUOTA_PAUSE_MS * TRACKING_TRIES, 'PostNL is being asked for another parcel; no request until its turn ends');
      }
      const rest = quota.restUntil - Date.now();
      if (rest > 0) {
        const message = 'PostNL refused every try of a recent request; no request until its quota frees up';
        if (rest > deadline - performance.now() - TURN_RESERVE_MS) throw selfPaced(rest, message);
        if (!await paused(rest, signal)) signal.throwIfAborted();
      }
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  async fetch(trackingNumber: string, context: TrackingContext = {}, postcode?: string | null, country?: string | null): Promise<CarrierResult> {
    const budget = context.budgetMs ?? LOOKUP_TIMEOUT_MS;
    if (!Number.isFinite(budget) || budget <= 0) throw new TypeError('PostNL timeout must be positive');
    const supplied = postcode?.trim().toUpperCase() ?? '';
    const address = supplied ? domesticAddress(supplied, country?.trim().toUpperCase() ?? '') : null;
    const comparable = comparableIdentifier(trackingNumber);
    const domestic = domesticNumber(comparable) && address !== null;
    // An S10 number PostNL issued is on both trackers; another post's is on the domestic one alone. So is a 3S parcel sent
    // within the Netherlands, while one bound abroad is on the international tracker too when it reads the barcode.
    const postal = isValidS10TrackingNumber(comparable);
    const both = (postal && comparable.endsWith('NL'))
      || (READABLE_3S.test(comparable) && address !== null && !address.startsWith('NL-'));
    // The international tracker calls another post's number incorrect, so it is not asked: its quota is shared with every
    // visitor. Without a postcode nobody is left to ask, which says nothing of the parcel.
    const anotherPosts = postal && !both;
    if (anotherPosts && !domestic) {
      throw new NoHistoryError(PROVIDER, 'PostNL shows another post\'s item only with its delivery postcode', { reason: 'tracker_not_listed' });
    }
    return runSteps({ carrier: 'spring-gds', budgetMs: budget, signal: context.signal, recorder: this.recorder }, [
      {
        id: 'domestic',
        enabled: domestic,
        // Half of the budget at most, so the international tracker can still be asked.
        run: async ({ signal, remainingMs }) => {
          const deadline = performance.now() + remainingMs;
          const answer = await this.domestic(trackingNumber, address!, signal,
            Math.max(1, Math.floor(Math.min(DOMESTIC_TIMEOUT_MS, remainingMs / 2))), deadline);
          if (!both) return answer;
          // The international tracker's scans are added when it answers in time; the domestic answer stands alone otherwise.
          try {
            return mergePostNLTrackers(answer, await this.international(trackingNumber, signal, Math.min(deadline, performance.now() + HISTORY_TIMEOUT_MS)));
          } catch (error) {
            if (cancelled(signal)) throw error;
            return answer;
          }
        },
      },
      {
        id: 'direct',
        enabled: !anotherPosts,
        // The international tracker shows parcels the domestic one does not.
        recovers: () => true,
        run: async ({ signal, remainingMs, previousError }) => {
          try {
            return await this.international(trackingNumber, signal, performance.now() + remainingMs);
          } catch (error) {
            if (!(error instanceof InputRequiredError) || !supplied) throw error;
            if (!address) {
              throw new InputRequiredError(PROVIDER, 'postcode', 'PostNL\'s domestic tracker takes a Dutch delivery postcode, or another country\'s with that country', { reason: 'postcode_mismatch' });
            }
            // The domestic tracker's own failure, a page or nothing in place of its reply among them, unless it found nothing either.
            if (previousError instanceof Error && !(previousError instanceof IndeterminateError && previousError.reason === 'portal_not_found')) throw previousError;
            throw new IndeterminateError(PROVIDER, 'PostNL found no parcel for that barcode and postcode', { reason: 'portal_not_found' });
          }
        },
      },
    ]);
  }
}

/** Kept for the host's legacy dispatch chain until it is deleted. */
export async function fetchPostNL(trackingNumber: string): Promise<CarrierResult> {
  return new PostNLTracker().fetch(trackingNumber);
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PostNLTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent, recorder: environment.recorder });
  return {
    id: 'spring-gds',
    recordsSteps: true,
    // The domestic tracker runs only for a 3S barcode or a valid S10 number with a postcode it can take. The
    // international visitor token and lookup are one step: both are keyless HTTP
    // on the same host, and each replays inside the step, the tracking call after a 429 until the step's deadline.
    steps: ['domestic', 'direct'],
    track: (input, context) => tracker.fetch(input.number, context, input.postcode, input.postcodeCountry),
    // Only the series the catalog's recognition pattern names: a 3S barcode PostNL
    // does not find may still be on the domestic tracker, behind a postcode. The hand-over a barcode for Spain names
    // by its digits says nothing about whether the parcel exists.
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => RECOGNIZED.test(comparableIdentifier(number)),
      { inconclusive: (error) => error instanceof IndeterminateError && error.reason === 'tracker_not_listed' }),
  };
};
