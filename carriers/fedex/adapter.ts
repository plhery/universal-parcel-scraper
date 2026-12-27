import { envChoice, envPercent } from '../../core/adapter/envChoice.js';
import { BrowserRouteTrial, retryShare } from '../../core/transport/browserRouteTrial.js';
import { RetryRouteTrial, type RetryRouteLease, type RetryRouteTrialStore, type TrialRoute } from '../../core/transport/retryRouteTrial.js';

import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { recognizeFromBrowserLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { fillPartialAnswer } from '../../core/result/partial.js';
import { withoutShortenedScans } from '../../core/result/repeats.js';
import { waitingReason } from '../../core/result/waitingReason.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { fedexGroundEconomyUspsNumber, fedexTrackedNumber } from '../../core/detection/fedex.js';
import { uspsPackageIdentifier } from '../../core/detection/usps.js';
import {
  carrierErrorKind,
  ChallengeError,
  IndeterminateError,
  InputRequiredError,
  InvalidInputError,
  RateLimitedError,
  SchemaError,
  TransportError,
  UpstreamHttpError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps, type StepContext } from '../../core/runner/index.js';
import { STAGES } from '../../core/status/index.js';
import { readReturnLeg, returnLegStage } from '../../core/status/returnLeg.js';
import { NOOP_RECORDER, outcomeOf, type StepRecorder } from '../../core/telemetry/index.js';
import {
  calendarDay,
  canadaProvinceTimeZone,
  countryCode,
  countryTimeZone,
  explicitOffsetTime,
  firstOccurrence,
  usStateTimeZone,
  type ParsedTime,
} from '../../core/time/index.js';
import { clean, cleanScalar, TRAWL_TRANSPORT_ALLOWANCE_MS, type TrawlClient } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';
import { countryZones } from '../../places/zones.js';
import { FedExApiClient, fedexApiCredentials, type FedExApiCredentials } from './api.js';
import { readInBrowser, type TrackingReply } from './browser.js';
import { fedexDateRequest, fedexScanStage, fedexStage, fedexStartsReturn, fedexStatus, statusForStage } from './status.js';

/**
 * FedEx, through its official Track API when the deployment has keys for it
 * (see `api.ts`), then through the tracking reply the public page reads itself,
 * in the browser service and, after its failures, in a private windowed Chrome
 * (see `browser.ts`). The replies become one shipment model, read by the same rules.
 *
 * The page at `fedextrack/?trknbr=` is a shell: every byte of tracking data
 * arrives as `POST https://api.fedex.com/track/v2/shipments`, a
 * browser-gated call. Plain HTTP and the deployed browser service received
 * HTTP 403 on 2026-09-22, while an interactive browser returned full history.
 * The browser service retains verified FedEx contexts for later lookups.
 * API rejection must stay a challenge so routing applies cooldown/fallback.
 * The browser's session is never replayed over plain HTTP.
 *
 * Response shape provenance: the page bundle's package model (`trackingNbr`,
 * `keyStatus`/`keyStatusCD`, `scanEventList` items with
 * `date`/`time`/`gmtOffset`/`scanLocation`/`status`/`statusCD`/`scanDetails`,
 * the hold location's `halCmpnyName`/`halAddress`, the delivery window's
 * `estDelTimeWindow` `estDelTmWindowStart`/`estDelTmWindowEnd`, and the "shipment facts"
 * `serviceDesc`, `pkgKgsWgt`/`totalKgsWgt`, `totalPieces`, `dimensions`, `delToDesc`, `driverName` and `shipperCmpnyName`),
 * and a delay's `exceptionReason` and `exceptionAction`.
 */
const TRACKING_BASE = 'https://www.fedex.com/fedextrack/';
const TRACK_API = 'https://api.fedex.com/track/v2/shipments';
const MAX_BYTES = 10_000_000;
const DEFAULT_TIMEOUT_MS = 90_000;
// How long the browser may wait for the page's own tracking call after the page settles.
const SETTLE_TIMEOUT_MS = 15_000;
// Captured replies beyond this many are noise, never the answer.
const MAX_CAPTURED = 20;
// The official API's share of a lookup; it answers in about a second.
const API_TIMEOUT_MS = 15_000;
const MAX_EVENTS_TO_INSPECT = 500;
const MAX_EVENTS_TO_RETURN = 100;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// A reused number's current shipment shows activity within this long, while every other shipment under it ended over
// ENDED_MS ago.
const CURRENT_MS = 60 * DAY_MS;
const ENDED_MS = 180 * DAY_MS;
// The least time a browser read of the page needs; a successful one takes 10 to 20 seconds. A route worker serves one
// lookup per browser: while every one is busy, the lookup waits only as long as this much of its budget would remain
// for the browser afterwards, and it reads again after a refused tracking call only with this much left.
const WORKER_BROWSER_MIN_MS = 15_000;
const WORKER_BUSY_WAIT_MAX_MS = 2_000;
// The private Chrome's share of a lookup: its read takes under 10 seconds, and lookups wait their turn at it.
const BROWSER_TIMEOUT_MS = 45_000;

/**
 * A failure another address can answer: a refusal, a rate limit, a service or connection that failed, or a page the
 * service could not load. A reply FedEx gave reads the same from anywhere. Read by kind: a browser service that fails
 * or can't be reached has error classes of its own.
 */
function answerableElsewhere(error: unknown): boolean {
  const kind = carrierErrorKind(error);
  return error instanceof UpstreamHttpError || kind === null
    || kind === 'challenge' || kind === 'transport' || kind === 'rate_limited';
}

/** Waits `ms`, or rejects with the signal's reason once it ends. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', ended); };
    const ended = () => { done(); reject(signal.reason); };
    const timer = setTimeout(() => { done(); resolve(); }, ms);
    signal.addEventListener('abort', ended, { once: true });
  });
}

export function normalizeFedExTrackingNumber(raw: string): string {
  // A scanned label barcode is tracked by the tracking number it carries. A
  // Ground Economy number's check digit is not enforced here: detection already
  // ranks by it, and a number a caller insists on still reaches FedEx.
  const number = fedexTrackedNumber(raw);
  if (!number) {
    throw new InvalidInputError('FedEx', 'FedEx tracking numbers must contain 12, 15 or 20 digits, or be a checksum-valid 22- or 34-digit FedEx label barcode');
  }
  return number;
}

export function fedexTrackingUrl(trackingNumber: string): string {
  const url = new URL(TRACKING_BASE);
  url.searchParams.set('trknbr', normalizeFedExTrackingNumber(trackingNumber));
  return url.toString();
}

/** An instant with its offset, or a day or wall clock without one. */
type Clock = Pick<CarrierEvent, 'time'> & { local_time?: string };

/**
 * A scan's clock. FedEx sends a local wall-clock pair plus its explicit
 * offset, assembled into an offset-carrying ISO string rather than parsed, so
 * no zone is ever guessed. A step FedEx dates by its day alone, as it does its
 * pickup, comes with a 00:00:00 time and no offset; it keeps the day in
 * `local_time` rather than a midnight. Any other unusable triple keeps no clock.
 */
function scanClock(scan: JsonObject): Clock {
  const date = cleanScalar(scan.date);
  const time = cleanScalar(scan.time);
  const offset = cleanScalar(scan.gmtOffset);
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!day) return {};
  if (/^\d{2}:\d{2}(?::\d{2})?$/.test(time) && /^[+-]\d{2}:?\d{2}$/.test(offset)) {
    const clock = time.length === 5 ? `${time}:00` : time;
    const parsed = explicitOffsetTime(`${date}T${clock}${offset}`);
    return parsed ? { time: parsed.iso } : {};
  }
  const local = !offset && /^00:00(?::00)?$/.test(time)
    ? calendarDay(Number(day[1]), Number(day[2]), Number(day[3])) : null;
  return local ? { local_time: local } : {};
}

// US states and Canadian provinces with places on more than one clock, and the
// countries whose islands keep another clock than the mainland zone they are given.
const SEVERAL_CLOCKS = new Set(['AK', 'FL', 'ID', 'IN', 'KS', 'KY', 'MI', 'ND', 'NE', 'NV', 'OR', 'SD', 'TN', 'TX',
  'BC', 'NL', 'NU', 'ON', 'QC', 'ES', 'PT']);

/** The zone of a place that keeps one clock: its country's, or its US state's or Canadian province's. */
function placeZone(country: string, region: string): string | null {
  if (country === 'US') return SEVERAL_CLOCKS.has(region) ? null : usStateTimeZone(region);
  if (country === 'CA') return SEVERAL_CLOCKS.has(region) ? null : canadaProvinceTimeZone(region);
  return SEVERAL_CLOCKS.has(country) ? null : countryTimeZone(country);
}

/** Where FedEx made a scan; each part is empty when it doesn't name it. */
interface ScanPlace { town: string; region: string; country: string }

/** The page names a US or Canadian scan's state ("MEMPHIS, TN") and any other scan's country ("BOLOGNA IT"). */
function pagePlace(location: string): ScanPlace {
  const [, town = '', comma, code = ''] = /^(.*?)(,?) ([A-Z]{2})$/.exec(location) ?? [];
  if (comma && usStateTimeZone(code)) return { town, region: code, country: 'US' };
  if (comma && canadaProvinceTimeZone(code)) return { town, region: code, country: 'CA' };
  return { town, region: '', country: code };
}

function apiScanPlace(value: unknown): ScanPlace {
  const place: JsonObject = isRecord(value) ? value : {};
  return {
    town: clean(place.city, 80), region: cleanScalar(place.stateOrProvinceCode).toUpperCase(), country: cleanScalar(place.countryCode).toUpperCase(),
  };
}

/** A scan's clock, read with its place, and the zone of a place that keeps one clock. */
function placed(clock: Clock, place: ScanPlace, readAt: number): { clock: Clock; zone: string | null } {
  const zone = placeZone(place.country, place.region);
  return { clock: placeClock(withoutLostOffset(clock, place, zone), zone, readAt), zone };
}

/**
 * Of a shipment months old FedEx can keep the delivery alone, on the wall clock of its place but with +00:00 for
 * its offset. Where no clock of the country is on UTC at that date, the time is read on the place's own: its
 * zone's, else its town's. A town the place reader doesn't know leaves a wall clock without an offset.
 */
function withoutLostOffset(clock: Clock, { town, region, country }: ScanPlace, zone: string | null): Clock {
  const shown = clock.time ? DateTime.fromISO(clock.time, { setZone: true }) : null;
  const zones = countryZones(country);
  if (!shown?.isValid || shown.offset !== 0 || !zones.length) return clock;
  const { year, month, day, hour, minute, second } = shown;
  const on = (own: string) => firstOccurrence(DateTime.fromObject({ year, month, day, hour, minute, second }, { zone: own }));
  if (zones.some((own) => on(own).offset === 0)) return clock;
  const place = zone || !town ? null : locatePlace([town, region].filter(Boolean).join(', '), { countries: [country] });
  const own = zone ?? (place?.precision === 'city' && place.country === country ? placeTimeZone(place) : null);
  const time = own && on(own).hour === hour ? on(own).toISO({ suppressMilliseconds: true }) : null;
  return time ? { time } : { local_time: shown.toFormat("yyyy-MM-dd'T'HH:mm:ss") };
}

/**
 * FedEx labels a scan it records after a clock change with the offset its
 * place has kept since, even when the scan came before: a hub's departure the
 * evening before October's change came as +01:00 among scans it had recorded
 * in time as +02:00. A label that is the place's offset at `readAt` but not at
 * the scan's wall clock is put back on the place's clock. A wall clock the
 * place repeats or skips keeps its label.
 */
function placeClock(clock: Clock, zone: string | null, readAt: number): Clock {
  const shown = clock.time && zone ? DateTime.fromISO(clock.time, { setZone: true }) : null;
  if (!zone || !shown?.isValid || DateTime.fromMillis(readAt, { zone }).offset !== shown.offset) return clock;
  const { year, month, day, hour, minute, second } = shown;
  const own = firstOccurrence(DateTime.fromObject({ year, month, day, hour, minute, second }, { zone }));
  if (!own.isValid || own.hour !== hour || own.minute !== minute) return clock;
  if (own.getPossibleOffsets().some((possible) => possible.offset === shown.offset)) return clock;
  const time = own.toISO({ suppressMilliseconds: true });
  return time ? { ...clock, time } : clock;
}

interface ListedScan {
  event: CarrierEvent;
  /** Its place in FedEx's list, which runs newest first. */
  index: number;
  /** The day of a scan without an instant, else empty. */
  day: string;
}

/**
 * Newest first. A scan with a time sorts by its instant, since each carries
 * its own offset, and one without a clock comes last. A scan dated by its day
 * alone could be any time from the day's start at UTC+14 to its end at UTC−12:
 * it goes below every scan certainly later, above every scan certainly earlier,
 * and in FedEx's own order among the rest. FedEx sorts it at its day's
 * midnight, below the shipper's data it received that day, which comes first:
 * it goes above that data.
 */
function newestFirst(scans: readonly ListedScan[]): CarrierEvent[] {
  const instant = (scan: ListedScan) => Date.parse(scan.event.time ?? '') || 0;
  const ordered = scans.filter((scan) => !scan.day).sort((left, right) => instant(right) - instant(left));
  for (const scan of scans.filter((scan) => scan.day)) {
    const start = Date.parse(`${scan.day}T00:00:00Z`);
    const at = ordered.findIndex((other) => other.day ? other.index > scan.index
      : instant(other) < start - 14 * HOUR_MS
        || (instant(other) < start + 36 * HOUR_MS && (other.index > scan.index || other.event.stage === 'registered')));
    ordered.splice(at < 0 ? ordered.length : at, 0, scan);
  }
  return ordered.map((scan) => scan.event);
}

/**
 * The API's clock for a scan: an ISO time with its offset. A step FedEx dates
 * by its day alone, which the tracking page sends as midnight without an offset,
 * keeps that day in `local_time`, as it does there.
 */
function apiClock(value: unknown): Clock {
  const raw = cleanScalar(value, 64);
  const parsed = explicitOffsetTime(raw);
  if (parsed) return { time: parsed.iso };
  const day = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00(?::00)?)?$/.exec(raw);
  const local = day ? calendarDay(Number(day[1]), Number(day[2]), Number(day[3])) : null;
  return local ? { local_time: local } : {};
}

/** A scan's place as the tracking page writes it, the town, then its state or province, else its country, and its postcode. */
function apiPlace(value: unknown): string {
  if (!isRecord(value)) return '';
  const city = clean(value.city, 80);
  const region = clean(value.stateOrProvinceCode, 40) || clean(value.countryCode, 8);
  return city && [city, region, cleanScalar(value.postalCode, 16)].filter(Boolean).join(', ');
}

// The page's label before the number a parcel goes back under, which the reply leaves out.
const LABEL_ALONE = /^return tracking number\s*:?$/i;

function scanDescription(status: string, details: string): string {
  if (details && !LABEL_ALONE.test(details) && !status.toLocaleLowerCase('en-US').includes(details.toLocaleLowerCase('en-US'))) {
    return clean(`${status} — ${details}`);
  }
  return status;
}

/** Delivery-date estimate as a calendar day; anything else is not an estimate. */
function expectedDelivery(value: unknown): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(cleanScalar(value, 64));
  return match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
}

/** A delivery estimate: its day, or the end of a window whose start is `expected_delivery_from`. */
type Estimate = Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'>;

interface WindowEnd {
  day: string;
  /** Its wall clock, `HH:MM`; empty for a day FedEx dates at midnight. */
  clock: string;
  instant: ParsedTime | null;
}

function windowEnd(value: unknown): WindowEnd | null {
  const raw = cleanScalar(value, 64);
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?)?/.exec(raw);
  const day = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  if (!match || !day) return null;
  const clock = match[4] && `${match[4]}:${match[5]}` !== '00:00' ? `${match[4]}:${match[5]}` : '';
  return { day, clock, instant: clock ? explicitOffsetTime(raw) : null };
}

/**
 * A window's two ends: two instants when both carry an offset, a slot on one day when
 * they carry wall clocks alone, and a range of days when both are days.
 */
function windowEstimate(beginsValue: unknown, endsValue: unknown): Estimate | null {
  const begins = windowEnd(beginsValue);
  const ends = windowEnd(endsValue);
  if (!begins || !ends) return null;
  if (begins.instant && ends.instant) {
    return begins.instant.timestamp < ends.instant.timestamp
      ? { expected_delivery_from: begins.instant.iso, expected_delivery: ends.instant.iso } : null;
  }
  if (begins.clock && ends.clock) {
    return begins.day === ends.day && begins.clock < ends.clock
      ? { expected_delivery: `${begins.day} ${begins.clock}–${ends.clock}` } : null;
  }
  if (begins.clock || ends.clock) return null;
  return begins.day < ends.day ? { expected_delivery_from: begins.day, expected_delivery: ends.day } : null;
}

/**
 * A delivered-at instant; offset-less or unparsable values are dropped. One at the wall clock of the delivery's scan
 * is that scan's, which was read with its place.
 */
function deliveredAt(value: unknown, scans: readonly FedExScan[]): string | null {
  const told = explicitOffsetTime(value)?.iso ?? null;
  const scan = told && scans.find(({ code, clock }) => code === 'DL' && (clock.time ?? clock.local_time)?.slice(0, 19) === told.slice(0, 19));
  return scan ? scan.clock.time ?? null : told;
}

/**
 * The hold location, read only while the parcel waits there: its name, then
 * its street and its town on their own lines when FedEx gives both. These are
 * the `halCmpnyName` and `halAddress` the page reads for a held parcel, or the
 * API's `holdAtLocation`. The recipient and shipper blocks are never a
 * fallback, and a residential hold address is someone's home, so it is never
 * projected.
 */
function holdLocation(nameValue: unknown, addressValue: unknown, residential: boolean): string {
  const name = clean(nameValue, 200);
  const address: JsonObject = isRecord(addressValue) ? addressValue : {};
  if (!name || residential || address.residential === true) return '';
  const lines = streetAndTown(address);
  return lines ? `${name}\n${lines}` : name;
}

/**
 * An address's street lines, then its town: "City, ST 12345" or, without a state or
 * province, "postcode city". Empty without a street or a town.
 */
function streetAndTown(address: JsonObject): string {
  const street = Array.isArray(address.streetLines)
    ? address.streetLines.map((line) => clean(line, 120)).filter(Boolean)
    : [];
  const city = clean(address.city, 80);
  if (street.length === 0 || !city) return '';
  const postcode = cleanScalar(address.postalCode, 16);
  // A US state or Canadian province comes before the postcode, after the town.
  const region = clean(address.stateOrProvinceCode, 40);
  const town = region ? `${city}, ${[region, postcode].filter(Boolean).join(' ')}` : [postcode, city].filter(Boolean).join(' ');
  return [street[0], street.slice(1).join(', '), town].filter(Boolean).join('\n');
}

/** The recipient's address: its street and town, else the town alone, with its state or province. */
function recipientAddress(address: unknown, city: unknown = undefined): string {
  const record: JsonObject = isRecord(address) ? address : {};
  const town = clean(record.city ?? city, 80);
  const region = clean(record.stateOrProvinceCode, 40);
  return streetAndTown(record) || (town && region ? `${town}, ${region}` : town);
}

// FedEx flags a parcel scanned in after the day's cutoff, or dropped off after the
// location's last pickup, as delayed (`DY`) or as a shipment exception (`SE`) while
// its wording reads as an ordinary pickup or drop-off: the parcel leaves on the next
// business day. Only that newest scan explains the flag.
const AFTER_CUTOFF = /\breceived after (?:fedex cutoff|final location pickup)\b/i;
const AFTER_CUTOFF_CODES = new Set(['DY', 'SE']);
// The page labels a delivery date FedEx moved "Delivery updated", under the delay code, with no
// scan of its own: unless its details name a problem, the parcel goes on as its newest scan says.
const DATE_MOVED = /^delivery updated$/i;
// Under the shipment-exception code the same label carries FedEx's note of a delivery it arranges with the shipper
// ("We have worked with the shipper to schedule your delivery"): an appointment, not a problem.
const SCHEDULED_WITH_SHIPPER = /\bwe (?:have worked|are working) with the shipper to schedule your delivery\b/i;
// Under the delivery-exception code, a later delivery day asked for: nobody tried to deliver, so the parcel keeps
// the stage of its newest scan, in transit at most.
const BEFORE_TRANSIT: ReadonlySet<string> = new Set(['registered', 'accepted', 'in_transit', 'customs']);

// Ground Economy can hand a parcel to the U.S. Postal Service for the last leg.
// FedEx then relays USPS's scans, the first naming the package number USPS
// tracks it under; most parcels instead say delivery stays with FedEx Ground.
const USPS_HAS_PARCEL = /\b(?:accepted by|at|with|delivered by) (?:the )?u\.?s\.? postal service\b/i;
// A negation before USPS in the same sentence says USPS does not have it.
const USPS_NEGATED = /\b(?:not|never|no longer)\b[^.;!?]*\bu\.?s\.? postal service\b/i;
const USPS_TRACKING_ID = /\btracking id\s*:?\s*(\d{22}|\d{26})\b/i;

/**
 * The USPS package number a parcel travels under once a scan shows USPS has
 * it: the one the scan names, else, for a 20-digit Ground Economy number whose
 * check digit passes, that number with 92 in front. Otherwise null.
 */
function uspsHandoff(scans: readonly FedExScan[], number: string): string | null {
  const texts = scans.map((scan) => scan.wording)
    .filter((text) => USPS_HAS_PARCEL.test(text) && !USPS_NEGATED.test(text));
  if (texts.length === 0) return null;
  for (const text of texts) {
    const named = uspsPackageIdentifier(USPS_TRACKING_ID.exec(text)?.[1] ?? '');
    if (named) return named;
  }
  return fedexGroundEconomyUspsNumber(number);
}

/** The partner the page names for the last leg, with the number it tracks the parcel under, when the catalog has it. */
function namedPartner(value: unknown): FedExShipment['partner'] {
  if (!isRecord(value)) return undefined;
  const carrier = carrierIdFromName(clean(value.partnerName));
  const number = cleanScalar(value.partnerTrackingNumber).replace(/[\s.-]/g, '').toLocaleUpperCase('en-US');
  return carrier && carrier !== 'fedex' && /^(?=.*\d)[A-Z0-9]{8,40}$/.test(number) ? { carrier, number } : undefined;
}

function errorCode(error: unknown): string {
  return isRecord(error) ? cleanScalar(error.code).toLocaleUpperCase('en-US') : '';
}

/** The newest calendar day these values name, or null without one. */
function newestDay(values: readonly unknown[]): number | null {
  let newest: number | null = null;
  for (const value of values) {
    const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(cleanScalar(value));
    const at = day ? Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : NaN;
    if (Number.isFinite(at) && (newest === null || at > newest)) newest = at;
  }
  return newest;
}

/**
 * FedEx reuses numbers and lists every shipment it keeps under one. The one with activity in the last 60 days is
 * the shipment tracked now when every other one ended over 180 days ago, and when all of them ended that long ago
 * the number has no current shipment (null). Any other choice stays refused: the qualifier is opaque and picking
 * one risks another recipient's parcel.
 */
function currentMatch<Match>(matches: readonly Match[], activity: (match: Match) => number | null, readAt: number): Match | null {
  if (matches.length === 1) return matches[0]!;
  const days = matches.map(activity);
  const ended = (day: number | null) => day !== null && readAt - day > ENDED_MS;
  if (days.every(ended)) return null;
  const current = days.flatMap((day, index) => day !== null && readAt - day <= CURRENT_MS ? [index] : []);
  if (current.length === 1 && days.every((day, index) => index === current[0] || ended(day))) return matches[current[0]!]!;
  throw new SchemaError('FedEx', 'FedEx returned several shipments for this number');
}

/** A page package's dates and its scans' days. */
function pageActivity(item: JsonObject): number | null {
  const scans = Array.isArray(item.scanEventList) ? item.scanEventList.filter(isRecord) : [];
  return newestDay([item.shipDt, item.tenderedDt, item.pickupDt, item.actDeliveryDt, item.lastScanDateTime, ...scans.map((scan) => scan.date)]);
}

/**
 * What FedEx returned instead of the number, for the error: each number's shape and whether it holds the requested one,
 * never the number itself ("12 digits", "34 digits holding it", "no number").
 */
function returnedShapes(numbers: readonly string[], number: string): string {
  const shape = (value: string) => value === '' ? 'no number'
    : `${value.length} ${/^\d+$/.test(value) ? 'digits' : 'characters'}${value.includes(number) ? ' holding it' : ''}`;
  return [...new Set(numbers.map(shape))].join(', ');
}

/** The page package that answers for the number, or null when FedEx keeps only ended shipments under it. */
function pageShipment(packages: readonly JsonObject[], number: string, readAt: number): JsonObject | null {
  const numbers = packages.map((item) => cleanScalar(item.trackingNbr).replace(/[\s.-]/g, '').toLocaleUpperCase('en-US'));
  const matches = packages.filter((_item, index) => numbers[index] === number);
  if (matches.length === 0) {
    throw new SchemaError('FedEx', `FedEx did not return the requested parcel (it returned ${returnedShapes(numbers, number)})`);
  }
  return currentMatch(matches, pageActivity, readAt);
}

/** An empty answer proves nothing either way, so it stays a retryable unknown. */
function notLocated(): CarrierResult {
  return {
    status: 'unknown',
    last_status_text: 'FedEx could not locate the shipment',
    last_update: null,
    expected_delivery: null,
    events: [],
  };
}

/** One scan, from either reply. */
interface FedExScan {
  /** Its status, then the detail it adds. */
  description: string;
  /** Both, as plain words for the status map and the USPS handoff. */
  wording: string;
  /** Its code, uppercased. */
  code: string;
  clock: Clock;
  location: string;
  /** Its place's zone, when the place keeps one clock. */
  zone: string | null;
}

/** A shipment as either reply gives it, its scans in FedEx's order, newest first. */
interface FedExShipment {
  scans: readonly FedExScan[];
  statusText: string;
  statusCode: string;
  statusDetails: string;
  /** Why the shipment is delayed and what somebody has to do about it, in FedEx's two sentences, the first of which it can leave without a full stop. */
  delay: string;
  /** Whether FedEx hands it over against a signature at the address only. */
  signature: boolean;
  estimate: Estimate;
  deliveredAt: unknown;
  /** FedEx's clock of the shipment's newest scan, which it can give without listing the scan. */
  lastScanAt?: unknown;
  /** The hold location, whether or not the parcel waits there yet. */
  holdLocation: string;
  /** The recipient's name, address and country, and who signed for the parcel. */
  receiver: string;
  receiverAddress: string;
  destination: string | null;
  signedBy: string;
  /** Where the parcel was handed over, as FedEx words it: "Receptionist/Front Desk". */
  handedAt: string;
  courier: string;
  /** The company that sent the parcel. */
  sender: string;
  service: string;
  weightKg: number | null;
  dimensions: string | null;
  /** The carrier FedEx names for the last leg, with its number. */
  partner?: { carrier: string; number: string } | undefined;
}

const GENERIC_TRANSIT = 'On the way';

const AVAILABLE_FOR_CLEARANCE = /\bpackage available for clearance\b/i;
const IMPORT_RELEASE = /\binternational shipment release - import\b/i;
const INCORRECT_ADDRESS = /\bincorrect address\b/i;

/** Stages of a parcel on its way, which a status FedEx gives without any scan does not establish. */
const MOVING = new Set(['accepted', 'in_transit', 'customs', 'out_for_delivery']);

/**
 * A result whose status says the parcel moves while no scan shows it, refused as inconclusive: FedEx has
 * answered "On the way" without scans for a shipment it held only a label for, and "Label created" with
 * that label again in the next lookup.
 */
function withScanEvidence(result: CarrierResult): CarrierResult {
  if (result.summary_only === true && MOVING.has(result.current_stage ?? '')) {
    throw new IndeterminateError('FedEx', 'FedEx gave a status of movement without any scan');
  }
  return result;
}

/** FedEx's scans at its own places or vehicles, which show that the parcel moved: not an option or a date asked for on the way. */
const MOVED_CODES = new Set(['AR', 'DP', 'IT', 'AF', 'CC', 'OD', 'DE', 'DL']);

/**
 * FedEx can list "Picked up" hours after the parcel left its origin, or once it is through the first hubs: that
 * pickup is a late record, not a second acceptance, so the parcel stays on its way. Whether the parcel moved before
 * the newest scan. Events are newest first.
 */
function latePickupsInTransit(events: readonly CarrierEvent[]): boolean {
  let moved = false;
  for (const event of [...events].reverse()) {
    if (event.stage === 'accepted' && moved) event.stage = 'in_transit';
    else if (MOVED_CODES.has(event.provider_code ?? '')) moved = true;
  }
  return moved;
}

/**
 * Stages the scans before a scan settle: a parcel "available for clearance" once its import is released goes on, as every
 * one FedEx listed so did, and an address found incorrect before any round is a problem, not a failed delivery. Whether
 * the newest scan is one of them. Events are newest first.
 */
function stagesFromBefore(events: readonly CarrierEvent[]): boolean {
  let newest = false;
  for (const [index, event] of events.entries()) {
    const text = event.description ?? '';
    // FedEx dates a release and the parcel's clearance at one instant.
    const before = (code: string, words: RegExp) => events.some((other, at) => other.provider_code === code
      && (at > index || (other.time !== undefined && other.time === event.time)) && words.test(other.description ?? ''));
    const stage = event.stage === 'customs' && event.provider_code === 'IT' && AVAILABLE_FOR_CLEARANCE.test(text)
      && before('CC', IMPORT_RELEASE) ? 'in_transit'
      : event.stage === 'failed_attempt' && event.provider_code === 'DE' && INCORRECT_ADDRESS.test(text) && !before('OD', /./) ? 'exception' : null;
    if (!stage) continue;
    event.stage = stage;
    newest ||= index === 0;
  }
  return newest;
}

function shipmentResult(shipment: FedExShipment, number: string): CarrierResult {
  const listed: ListedScan[] = [];
  const seen = new Set<string>();
  for (const [index, scan] of shipment.scans.entries()) {
    if (!scan.description) continue;
    // An option asked for once the parcel is delivered moves nothing.
    const afterDelivery = scan.code === 'RR' && shipment.scans.slice(index + 1).some(({ code }) => code === 'DL');
    const stage = afterDelivery ? 'delivered' : fedexScanStage(scan.code, scan.wording);
    const { clock } = scan;
    const event: CarrierEvent = {
      ...clock,
      ...(scan.location ? { location: scan.location } : {}),
      description: scan.description,
      ...(scan.code ? { provider_code: scan.code } : {}),
      ...(stage ? { stage } : {}),
      ...(afterDelivery ? { stage_source: 'none' } : {}),
    };
    const identity = JSON.stringify([clock.time ?? clock.local_time ?? '', event.location ?? '', event.description]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    listed.push({ event, index, day: clock.local_time?.slice(0, 10) ?? '' });
  }
  // FedEx writes its generic "On the way" beside a specific scan at the same instant and place, as
  // beside "Departed FedEx hub": a second copy of that scan.
  const at = (event: CarrierEvent) => JSON.stringify([event.time ?? event.local_time ?? '', event.location ?? '']);
  const specific = new Set(listed.filter(({ event }) => event.description !== GENERIC_TRANSIT).map(({ event }) => at(event)));
  // It can also list a scan bare and again with its detail after " — ": the detailed line stays.
  const fuller = new Set(withoutShortenedScans(listed.map(({ event }) => event), ' — '));
  const kept = listed.filter(({ event }) => (event.description !== GENERIC_TRANSIT || !specific.has(at(event))) && fuller.has(event));
  const ordered = newestFirst(kept);
  const moved = latePickupsInTransit(ordered);
  const settled = stagesFromBefore(ordered);
  // From "Returning package to shipper" on, the movements take the parcel back and its delivery is the shipper's.
  const goingBack = readReturnLeg(ordered, (event) => fedexStartsReturn(event.provider_code ?? null, event.description ?? ''));
  const trimmed = ordered.slice(0, MAX_EVENTS_TO_RETURN);
  const newest = trimmed[0];
  const { statusText: keyStatus, statusDetails } = shipment;
  const keyStatusCD = shipment.statusCode.toUpperCase();
  const statusText = keyStatus || newest?.description || 'Tracking information received';
  const wording = fedexStage(`${keyStatus} ${statusDetails}`);
  const namesProblem = Boolean(wording && statusForStage(wording) === 'exception');
  const afterCutoff = AFTER_CUTOFF_CODES.has(keyStatusCD) && newest?.stage === 'accepted'
    && AFTER_CUTOFF.test(newest.description ?? '') && !namesProblem;
  const dateMoved = DATE_MOVED.test(keyStatus) && !namesProblem
    && (keyStatusCD === 'DY' || (keyStatusCD === 'SE' && SCHEDULED_WITH_SHIPPER.test(statusDetails)));
  const dateRequested = keyStatusCD === 'DE' && fedexDateRequest(`${keyStatus} ${statusDetails}`);
  // The newest scan's stage, where the package's flag says nothing more.
  const standing = afterCutoff ? 'accepted' : dateMoved ? STAGES.find((value) => value === newest?.stage)
    : dateRequested ? STAGES.find((value) => value === newest?.stage && BEFORE_TRANSIT.has(value)) ?? 'in_transit' : undefined;
  // A summary whose code and wording the map does not know leaves the newest scan to lead: "We have your package"
  // beside an "In FedEx possession" scan, before the pickup.
  const stated = standing ?? fedexScanStage(keyStatusCD || null, `${keyStatus} ${statusDetails}`) ?? STAGES.find((value) => value === newest?.stage);
  const told = settled && newest?.provider_code === keyStatusCD ? STAGES.find((value) => value === newest.stage) ?? stated
    : stated === 'accepted' && moved ? 'in_transit' : stated;
  const stage = goingBack && told ? returnLegStage(told) : told;
  const status = stage && (standing || goingBack || told !== stated) ? statusForStage(stage)
    : fedexStatus(keyStatusCD, `${keyStatus} ${statusDetails}`, trimmed.length > 0);
  const delivered = stage === 'delivered';
  const handedOver = delivered ? deliveredAt(shipment.deliveredAt, shipment.scans) : null;
  // FedEx can answer a status without listing a single scan. The summary then keeps FedEx's own clock of the
  // step it states, the delivery, else the newest scan: without a date, recognition cannot tell the shipment
  // from an earlier one under a reused number, and leaves the parcel unclaimed.
  const summaryUpdate = newest ? null
    : handedOver ?? explicitOffsetTime(shipment.lastScanAt)?.iso ?? null;
  // No delivery to the recipient is planned for a parcel that waits to be collected or goes back.
  const estimate = delivered || goingBack || stage === 'ready_for_pickup' ? null : shipment.estimate;
  const pickupPoint = stage === 'ready_for_pickup' ? shipment.holdLocation : '';
  const postal = uspsHandoff(shipment.scans, number);
  // A host starts a scan dated by its day alone at midnight on the result's zone, else the catalog's
  // UTC, the evening before for a pickup in the United States: the day's scans' place gives it.
  const dayZones = new Set(shipment.scans.filter(({ clock }) => !clock.time && clock.local_time).map(({ zone }) => zone));
  const dayZone = dayZones.size === 1 ? [...dayZones][0] : null;
  return {
    status,
    // FedEx's own codes and terms decide it, as they decide its scans.
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: statusText,
    ...waitingReason(stage, shipment.delay),
    last_update: newest?.time || summaryUpdate,
    // A newest scan dated by its day alone has no instant, only that day.
    ...(!newest?.time && typeof newest?.local_time === 'string' ? { last_update_local: newest.local_time } : {}),
    ...(dayZone ? { timezone: dayZone } : {}),
    expected_delivery: estimate?.expected_delivery ?? null,
    ...(estimate?.expected_delivery_from ? { expected_delivery_from: estimate.expected_delivery_from } : {}),
    ...(handedOver ? { delivered_at: handedOver } : {}),
    ...(pickupPoint ? { pickup_point: pickupPoint } : {}),
    ...(shipment.receiver ? { receiver_name: shipment.receiver } : {}),
    ...(shipment.receiverAddress ? { receiver_address: shipment.receiverAddress } : {}),
    ...(shipment.destination ? { destination_country: shipment.destination } : {}),
    ...(delivered && shipment.signedBy ? { signed_by: shipment.signedBy } : {}),
    ...(delivered && shipment.handedAt ? { delivery_note: shipment.handedAt } : {}),
    ...(stage === 'out_for_delivery' && shipment.courier ? { courier_name: shipment.courier } : {}),
    ...(shipment.sender ? { sender_name: shipment.sender } : {}),
    ...(shipment.signature ? { signature_required: true } : {}),
    ...(shipment.service ? { service_name: shipment.service } : {}),
    ...(shipment.weightKg ? { weight_kg: shipment.weightKg } : {}),
    ...(shipment.dimensions ? { dimensions_text: shipment.dimensions } : {}),
    ...(shipment.partner ? { delivery_carrier: shipment.partner.carrier, delivery_tracking_number: shipment.partner.number }
      : postal ? { delivery_carrier: 'usps', delivery_tracking_number: postal } : {}),
    ...(trimmed.length === 0 ? { summary_only: true } : {}),
    events: trimmed,
  };
}

/** Where the parcel was handed over, in FedEx's words; none for "Other", which names no place. */
function handedAt(value: unknown): string {
  const place = clean(value, 120);
  return /^other$/i.test(place) ? '' : place;
}

// FedEx's other signature service, "Indirect Signature Required", also takes a neighbour's or a signed door tag.
const SIGNED_AT_THE_ADDRESS = /^(?:direct|adult) signature required$/i;

/** Whether the services booked for a shipment name a signature that somebody at the address has to give. */
function signedForAtTheAddress(services: unknown): boolean {
  return Array.isArray(services) && services.some((service) => SIGNED_AT_THE_ADDRESS.test(clean(service, 80)));
}

function kilograms(value: unknown, factor = 1): number | null {
  const amount = Number(cleanScalar(value, 16) || NaN) * factor;
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 1000) / 1000 : null;
}

function measured(sides: readonly unknown[], unit: string): string | null {
  const lengths = sides.map((side) => Number(cleanScalar(side, 16) || NaN));
  return ['cm', 'in'].includes(unit) && lengths.length === 3 && lengths.every((side) => Number.isFinite(side) && side > 0)
    ? `${lengths.join(' × ')} ${unit}` : null;
}

/** The parcel's own weight. The shipment's total stands for it only when the shipment is that one parcel. */
function pageWeight(shipment: JsonObject): number | null {
  const alone = !(Number(cleanScalar(shipment.totalPieces, 8)) > 1);
  return kilograms(shipment.pkgKgsWgt) ?? (alone ? kilograms(shipment.totalKgsWgt) : null);
}

/** The page's "20x14x14 in." or "29x30x19 cms". */
function pageDimensions(value: unknown): string | null {
  const [, sides = '', unit = ''] = /^([\d.]+(?:\s*x\s*[\d.]+){2})\s*(in|cm)s?\.?$/i.exec(clean(value, 60)) ?? [];
  return measured(sides.split(/\s*x\s*/i), unit.toLowerCase());
}

/** The API lists a weight and a size per unit it knows, kilograms and centimetres or pounds and inches: the metric one, else the first. */
function apiWeight(value: unknown): number | null {
  const weights = Array.isArray(value) ? value.filter(isRecord) : [];
  const unit = (entry: JsonObject) => cleanScalar(entry.unit, 8).toUpperCase();
  return kilograms(weights.find((entry) => unit(entry) === 'KG')?.value) ?? kilograms(weights.find((entry) => unit(entry) === 'LB')?.value, 0.45359237);
}

function apiDimensions(value: unknown): string | null {
  const sizes = (Array.isArray(value) ? value.filter(isRecord) : [])
    .map((size) => measured([size.length, size.width, size.height], cleanScalar(size.units, 8).toLowerCase())).filter(Boolean);
  return sizes.find((size) => size?.endsWith('cm')) ?? sizes[0] ?? null;
}

/** The structured answer of the tracking page's own API call. */
export function parseFedExTrackingResponse(payload: unknown, trackingNumber: string, readAt = Date.now()): CarrierResult {
  const number = normalizeFedExTrackingNumber(trackingNumber);
  if (!isRecord(payload) || !isRecord(payload.output)) {
    throw new SchemaError('FedEx', 'FedEx returned an invalid tracking response');
  }
  const output = payload.output;
  const packages = Array.isArray(output.packages) ? output.packages.filter(isRecord) : null;
  if (!packages) throw new SchemaError('FedEx', 'FedEx returned an invalid tracking response');
  if (packages.length === 0) {
    const codes = Array.isArray(output.errorList) ? output.errorList.map(errorCode).join(' ') : '';
    if (/AUTHENTICAT|AUTHORIZATION/.test(codes)) {
      throw new InputRequiredError('FedEx', 'recipient verification',
        'FedEx requires recipient verification for this shipment');
    }
    return notLocated();
  }
  const shipment = pageShipment(packages, number, readAt);
  if (!shipment) return notLocated();
  const scans = Array.isArray(shipment.scanEventList) ? shipment.scanEventList.filter(isRecord) : [];
  const errors = Array.isArray(shipment.errorList) ? shipment.errorList.filter(isRecord) : [];
  const codes = errors.map(errorCode).join(' ');
  // Error replies can echo the number with a default status and an empty scan.
  // Those placeholders cannot establish a shipment, even when the status says moving.
  if (/TRACKINGNUMBER|NOTFOUND|NOT FOUND|NO TRACKING/.test(codes)) return notLocated();
  const keyStatus = clean(shipment.keyStatus);
  const keyStatusCD = cleanScalar(shipment.keyStatusCD);
  const statusDetails = clean(shipment.statusWithDetails);
  if (scans.length === 0 && !keyStatus && !keyStatusCD) {
    if (/AUTHENTICAT|AUTHORIZATION/.test(codes)) {
      throw new InputRequiredError('FedEx', 'recipient verification',
        'FedEx requires recipient verification for this shipment');
    }
    throw new SchemaError('FedEx', 'FedEx returned no usable tracking status');
  }
  return shipmentResult({
    scans: scans.slice(0, MAX_EVENTS_TO_INSPECT).map((raw) => ({
      description: scanDescription(clean(raw.status), clean(raw.scanDetails)),
      wording: `${clean(raw.status)} ${clean(raw.scanDetails)}`,
      code: cleanScalar(raw.statusCD).toLocaleUpperCase('en-US'),
      ...placed(scanClock(raw), pagePlace(clean(raw.scanLocation)), readAt),
      location: clean(raw.scanLocation),
    })),
    statusText: keyStatus,
    statusCode: keyStatusCD,
    statusDetails,
    delay: [shipment.exceptionReason, shipment.exceptionAction].map((part) => clean(part, 300)).filter(Boolean).join('. ').replace(/([.!?])\. /g, '$1 '),
    signature: signedForAtTheAddress(shipment.specialHandlingServicesList),
    estimate: pageEstimate(shipment),
    deliveredAt: shipment.actDeliveryDt,
    lastScanAt: shipment.lastScanDateTime,
    holdLocation: holdLocation(shipment.halCmpnyName, shipment.halAddress, shipment.halresidential === true),
    receiver: clean(shipment.recipientName, 160) || clean(shipment.recipientCmpnyName, 160),
    receiverAddress: recipientAddress(shipment.recipientAddress, shipment.recipientCity),
    destination: countryCode(shipment.recipientCntryCD) ?? countryCode(isRecord(shipment.recipientAddress) ? shipment.recipientAddress.countryCode : null),
    signedBy: clean(shipment.receivedByNm, 160),
    handedAt: handedAt(shipment.delToDesc),
    courier: clean(shipment.driverName, 80),
    // A shipper can ask FedEx to hide its name.
    sender: shipment.maskShipper === true ? '' : clean(shipment.shipperCmpnyName, 160),
    service: clean(shipment.serviceDesc, 80),
    weightKg: pageWeight(shipment),
    dimensions: pageDimensions(shipment.dimensions),
    partner: namedPartner(shipment.lastMileOptimizationInformation)
      ?? namedPartner(isRecord(shipment.additionalInformation) ? shipment.additionalInformation.lastMileOptimizationInformation : undefined),
  }, number);
}

/** The time of the first `dateAndTimes` entry of one of these types, in that order. */
function apiDate(result: JsonObject, ...types: string[]): unknown {
  const dates = Array.isArray(result.dateAndTimes) ? result.dateAndTimes.filter(isRecord) : [];
  for (const type of types) {
    const found = dates.find((entry) => cleanScalar(entry.type).toUpperCase() === type);
    if (found) return found.dateTime;
  }
  return undefined;
}

/**
 * An estimated day and a window: the window when it falls on that day or there is no such day,
 * else the day. A window without both ends still gives its end's day.
 */
function dayOrWindow(dayValue: unknown, begins: unknown, ends: unknown): Estimate {
  const day = expectedDelivery(dayValue);
  const range = windowEstimate(begins, ends);
  const onDay = (value: string | null | undefined) => !value || value.slice(0, 10) === day;
  if (range && (!day || (onDay(range.expected_delivery_from) && onDay(range.expected_delivery)))) return range;
  return { expected_delivery: day ?? expectedDelivery(ends) };
}

/**
 * The page's estimate: the day of `estDeliveryDt`, which ends the service's commitment, and the
 * `estDelTimeWindow` the page shows once a delivery day is planned, out for delivery for instance.
 */
function pageEstimate(shipment: JsonObject): Estimate {
  const window = isRecord(shipment.estDelTimeWindow) ? shipment.estDelTimeWindow : {};
  return dayOrWindow(shipment.estDeliveryDt, window.estDelTmWindowStart, window.estDelTmWindowEnd);
}

/**
 * The API's estimate: the day of `ESTIMATED_DELIVERY`, which FedEx dates at midnight, and
 * `estimatedDeliveryTimeWindow`.
 */
function apiEstimate(result: JsonObject): Estimate {
  const window = isRecord(result.estimatedDeliveryTimeWindow) && isRecord(result.estimatedDeliveryTimeWindow.window)
    ? result.estimatedDeliveryTimeWindow.window : {};
  return dayOrWindow(apiDate(result, 'ESTIMATED_DELIVERY'), window.begins, window.ends);
}

/**
 * The official Track API's answer (`POST /track/v1/trackingnumbers`). It reads
 * the scans, the latest status, the delivery dates, the hold location, the
 * recipient or else the address delivered to, who signed and where, the sending company,
 * the service, and the parcel's weight and size.
 */
export function parseFedExApiResponse(payload: unknown, trackingNumber: string, readAt = Date.now()): CarrierResult {
  const number = normalizeFedExTrackingNumber(trackingNumber);
  const complete = isRecord(payload) && isRecord(payload.output) && Array.isArray(payload.output.completeTrackResults)
    ? payload.output.completeTrackResults.filter(isRecord) : null;
  if (!complete) throw new SchemaError('FedEx', 'FedEx API returned an invalid tracking response');
  const bound = (value: unknown) => cleanScalar(value).replace(/[\s.-]/g, '').toLocaleUpperCase('en-US') === number;
  const results = complete.filter((entry) => bound(entry.trackingNumber))
    .flatMap((entry) => Array.isArray(entry.trackResults) ? entry.trackResults.filter(isRecord) : [])
    .filter((result) => bound(isRecord(result.trackingNumberInfo) ? result.trackingNumberInfo.trackingNumber : undefined));
  if (results.length === 0) {
    const numbers = complete.map((entry) => cleanScalar(entry.trackingNumber).replace(/[\s.-]/g, '').toLocaleUpperCase('en-US'));
    throw new SchemaError('FedEx', `FedEx did not return the requested parcel (it returned ${returnedShapes(numbers, number)})`);
  }
  const result = currentMatch(results, (match) => newestDay([
    ...(Array.isArray(match.dateAndTimes) ? match.dateAndTimes.filter(isRecord).map((entry) => entry.dateTime) : []),
    ...(Array.isArray(match.scanEvents) ? match.scanEvents.filter(isRecord).map((scan) => scan.date) : []),
  ]), readAt);
  if (!result) return notLocated();
  const code = errorCode(result.error);
  if (/AUTHENTICAT|AUTHORIZATION/.test(code)) {
    throw new InputRequiredError('FedEx', 'recipient verification', 'FedEx requires recipient verification for this shipment');
  }
  if (/TRACKINGNUMBER|NOTFOUND|NOT FOUND|NO TRACKING/.test(code)) return notLocated();
  const scans = Array.isArray(result.scanEvents) ? result.scanEvents.filter(isRecord) : [];
  const latest: JsonObject = isRecord(result.latestStatusDetail) ? result.latestStatusDetail : {};
  const statusText = clean(latest.description);
  const statusCode = cleanScalar(latest.code);
  if (scans.length === 0 && !statusText && !statusCode) {
    throw new SchemaError('FedEx', 'FedEx returned no usable tracking status');
  }
  const reasons = Array.isArray(latest.ancillaryDetails)
    ? latest.ancillaryDetails.filter(isRecord).map((detail) => clean(detail.reasonDescription)).filter(Boolean) : [];
  const hold: JsonObject = isRecord(result.holdAtLocation) ? result.holdAtLocation : {};
  const held: JsonObject = isRecord(hold.locationContactAndAddress) ? hold.locationContactAndAddress : {};
  const recipient: JsonObject = isRecord(result.recipientInformation) ? result.recipientInformation : {};
  const contact: JsonObject = isRecord(recipient.contact) ? recipient.contact : {};
  const delivery: JsonObject = isRecord(result.deliveryDetails) ? result.deliveryDetails : {};
  const shipperBlock: JsonObject = isRecord(result.shipperInformation) ? result.shipperInformation : {};
  const shipper: JsonObject = isRecord(shipperBlock.contact) ? shipperBlock.contact : {};
  const packageBlock: JsonObject = isRecord(result.packageDetails) ? result.packageDetails : {};
  const size: JsonObject = isRecord(packageBlock.weightAndDimensions) ? packageBlock.weightAndDimensions : {};
  return shipmentResult({
    scans: scans.slice(0, MAX_EVENTS_TO_INSPECT).map((raw) => ({
      description: scanDescription(clean(raw.eventDescription), clean(raw.exceptionDescription)),
      wording: `${clean(raw.eventDescription)} ${clean(raw.exceptionDescription)}`,
      code: cleanScalar(raw.eventType).toLocaleUpperCase('en-US'),
      ...placed(apiClock(raw.date), apiScanPlace(raw.scanLocation), readAt),
      location: apiPlace(raw.scanLocation),
    })),
    statusText,
    statusCode,
    statusDetails: reasons.join(' '),
    // The API's reason is the scan's, and what it says to do is written for the shipper's own systems.
    delay: '',
    signature: signedForAtTheAddress(Array.isArray(result.specialHandlings)
      ? result.specialHandlings.filter(isRecord).map((service) => service.description) : undefined),
    estimate: apiEstimate(result),
    deliveredAt: apiDate(result, 'ACTUAL_DELIVERY'),
    holdLocation: holdLocation(isRecord(held.contact) ? held.contact.companyName : undefined, held.address, false),
    receiver: clean(contact.personName, 160) || clean(contact.companyName, 160),
    receiverAddress: recipientAddress(recipient.address) || recipientAddress(delivery.actualDeliveryAddress),
    destination: countryCode(isRecord(recipient.address) ? recipient.address.countryCode : null),
    signedBy: clean(delivery.signedByName, 160) || clean(delivery.receivedByName, 160),
    handedAt: handedAt(delivery.locationDescription),
    // FedEx's published schema has no field for the driver.
    courier: '',
    sender: clean(shipper.companyName, 160),
    service: clean(isRecord(result.serviceDetail) ? result.serviceDetail.description : undefined, 80),
    weightKg: apiWeight(size.weight),
    dimensions: apiDimensions(size.dimensions),
  }, number);
}

/**
 * The page the browser rendered, read only to tell a bot challenge from an
 * inconclusive load. The page renders its "can't find that tracking number"
 * notice both for unknown numbers and for tracking calls the edge refused,
 * so rendered text never decides not-found: only the structured reply does.
 */
export function parseFedExTrackingHtml(page: string): 'challenged' | 'inconclusive' {
  const $ = load(page);
  $('script, style, noscript').remove();
  const visible = clean($('body').text(), 20_000);
  if (/access denied|system down|just a moment|attention required|are you a robot|verify you are human|before you proceed/i.test(visible)) {
    return 'challenged';
  }
  return 'inconclusive';
}

export interface FedExTrackerOptions {
  timeoutMs?: number;
  /** The browser service, or null when none is configured. */
  trawl?: TrawlClient | null;
  /** Independent service which attests authenticated proxy tunnels for the page and API. */
  residentialTrawl?: TrawlClient | null;
  /** Share of qualifying retries sent to that service, from zero to one, while no datacenter service is configured. */
  residentialRetryShare?: number;
  /**
   * Independent service behind datacenter proxies, attesting its tunnels the same way. Once
   * configured, every qualifying retry takes it or, as `retryTrial` assigns, the residential one.
   */
  datacenterTrawl?: TrawlClient | null;
  /** Bounded, persisted assignment of retries between the datacenter and residential services. */
  retryTrial?: RetryRouteTrial | null;
  /**
   * Where the first browser attempt goes: the original route (`default`), or the datacenter service
   * once it is configured (`datacenter`). Either way, every qualifying retry takes the datacenter service.
   */
  firstRoute?: 'default' | 'datacenter';
  /** The deployment's FedEx API project, or null without one. */
  api?: FedExApiCredentials | null;
  /** The Playwright endpoint of a private windowed Chrome, which reads the page after the service's tries fail; null without one. */
  browserEndpoint?: string | null;
  fetcher?: typeof fetch;
  recorder?: StepRecorder;
}

export class FedExTracker {
  readonly timeoutMs: number;
  readonly #trawl: TrawlClient | null;
  readonly #residentialTrawl: TrawlClient | null;
  readonly #residentialRetryShare: number;
  readonly #datacenterTrawl: TrawlClient | null;
  readonly #retryTrial: RetryRouteTrial | null;
  readonly #firstRoute: 'default' | 'datacenter';
  readonly #api: FedExApiClient | null;
  readonly #browserEndpoint: string | null;
  readonly #fetcher: typeof fetch | undefined;
  readonly #recorder: StepRecorder;

  constructor(options: FedExTrackerOptions = {}) {
    if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
      throw new TypeError('FedEx timeout must be positive');
    }
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#trawl = options.trawl ?? null;
    this.#residentialTrawl = options.residentialTrawl ?? null;
    this.#residentialRetryShare = retryShare(options.residentialRetryShare ?? 0.5);
    this.#datacenterTrawl = options.datacenterTrawl ?? null;
    // The trial needs both services; without the residential one every retry takes the datacenter's.
    this.#retryTrial = this.#datacenterTrawl && this.#residentialTrawl ? options.retryTrial ?? null : null;
    void this.#retryTrial?.load();
    if (options.firstRoute !== undefined && options.firstRoute !== 'default' && options.firstRoute !== 'datacenter') {
      throw new TypeError('FedEx first route must be default or datacenter');
    }
    this.#firstRoute = options.firstRoute === 'datacenter' && this.#datacenterTrawl ? 'datacenter' : 'default';
    this.#api = options.api ? new FedExApiClient(options.api, options.fetcher) : null;
    this.#browserEndpoint = options.browserEndpoint?.trim() || null;
    this.#fetcher = options.fetcher;
    this.#recorder = options.recorder ?? NOOP_RECORDER;
  }

  async fetch(trackingNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeFedExTrackingNumber(trackingNumber);
    // Plain HTTP to the page's own API is refused; without FedEx API keys only a browser reads it.
    const trawl = this.#trawl;
    const api = this.#api;
    const endpoint = this.#browserEndpoint;
    if (!trawl && !api && !endpoint) {
      throw new ChallengeError(
        'FedEx',
        'FedEx challenged direct tracking; configure FLARESOLVERR_URL for browser fallback',
      );
    }
    const browserMs = (remainingMs: number) => Math.max(1, Math.floor(Math.min(this.timeoutMs, remainingMs)));
    const trial = new BrowserRouteTrial({ primary: trawl, alternative: this.#residentialTrawl,
      route: 'residential', share: this.#residentialRetryShare, steps: ['trawl'], recorder: this.#recorder,
      routes: { datacenter: this.#datacenterTrawl, residential: this.#residentialTrawl } });
    // The worker's report for the retry: its bytes, and whether it named the lease it was given and cut it.
    let report: { bytes?: number; verified: boolean; limited: boolean } = { verified: false, limited: false };
    const browser = async (client: TrawlClient, remainingMs: number, signal: AbortSignal, route: 'default' | TrialRoute = 'default',
      lease: RetryRouteLease | null = null) => {
      const started = performance.now();
      for (;;) {
        const left = remainingMs - (performance.now() - started);
        try {
          return trial.result(await this.#trawlResult(client, number, browserMs(left), signal, route,
            family => trial.observeFamily(family), proof => {
              trial.observeBytes(proof.bytes);
              // Only the lease's own bytes: whatever another lookup carried was charged to that one.
              report = { ...(typeof proof.bytes === 'number' && Number.isSafeInteger(proof.bytes) && proof.bytes >= 0 ? { bytes: proof.bytes } : {}),
                verified: lease !== null && proof.lease === lease.id && proof.allowance === lease.allowanceBytes,
                limited: proof.limited === true };
            }, lease));
        } catch (error) {
          // A busy worker answers 503 with Retry-After before it takes the request or its lease; one stopping answers without it.
          const wait = route !== 'default' && error instanceof UpstreamHttpError && error.status === 503 && error.retryAfterMs !== undefined
            ? Math.min(Math.max(error.retryAfterMs, 250), WORKER_BUSY_WAIT_MAX_MS) : null;
          if (wait === null || remainingMs - (performance.now() - started) - wait < WORKER_BROWSER_MIN_MS) throw error;
          await pause(wait, signal);
        }
      }
    };
    // Without a caller's budget the lookup leaves the service its own time and
    // the request the allowance to bring the answer back.
    // The private Chrome reads within what the service's tries leave, and has its own time only without the service.
    const budgetMs = context.budgetMs ?? (api ? API_TIMEOUT_MS : 0)
      + (trawl ? this.timeoutMs + TRAWL_TRANSPORT_ALLOWANCE_MS : endpoint ? BROWSER_TIMEOUT_MS : 0);
    const lookupStarted = performance.now();
    return runSteps<CarrierResult>({
      carrier: 'fedex',
      budgetMs,
      signal: context.signal,
      recorder: trial.recorder,
    }, [
      // FedEx's own API answers in a second; it leaves the browser at least half the budget.
      ...(api ? [{ id: 'api', run: ({ remainingMs, signal }: StepContext) => this.#apiResult(api, number,
        Math.max(1, Math.floor(Math.min(API_TIMEOUT_MS, trawl || endpoint ? remainingMs / 2 : remainingMs))), signal) }] : []),
      ...(trawl ? [
        // The page answers what the API could not, except a shipment the recipient must verify.
        { id: 'trawl', recovers: (error: unknown) => !(error instanceof InputRequiredError),
          run: ({ remainingMs, signal }: StepContext) => this.#firstRoute === 'datacenter'
            ? browser(trial.primary('datacenter')!, remainingMs, signal, 'datacenter')
            : browser(trial.primary()!, remainingMs, signal) },
        // The service discards a context whose tracking call was refused, so a
        // second read starts a fresh one: Akamai's 403 is intermittent. With too little budget left for
        // that read to finish, the refusal stands and the caller keeps its time.
        { id: 'trawl', recovers: (error: unknown) => error instanceof ChallengeError && error.reason === 'api_denied' && error.status === 403
            && budgetMs - (performance.now() - lookupStarted) >= WORKER_BROWSER_MIN_MS,
          run: async ({ remainingMs, signal }: StepContext) => {
            if (!this.#datacenterTrawl) {
              const client = trial.retry()!;
              return browser(client, remainingMs, signal, trial.isAlternate ? 'residential' : 'default');
            }
            // Never the original route: the trial assigns datacenter or residential, else datacenter, whichever took the first attempt.
            // The trial waits for its store within a quarter of the budget; a residential route has its reservation saved.
            const started = performance.now();
            const assignment = this.#retryTrial ? await this.#retryTrial.assign({ budgetMs: remainingMs / 4 }) : null;
            const route = assignment?.route ?? 'datacenter';
            const client = trial.retry(route)!;
            report = { verified: false, limited: false };
            const left = Math.max(1, Math.floor(remainingMs - (performance.now() - started)));
            try {
              const result = await browser(client, left, signal, route, assignment?.lease ?? null);
              assignment?.settle({ outcome: 'ok', history: Boolean(result.events?.some(event => event.time || event.local_time)), ...report });
              return result;
            } catch (error) {
              assignment?.settle({ outcome: outcomeOf(error), history: false, ...report });
              throw error;
            }
          } },
      ] : []),
      // The edge refuses the service's routes in spells, while it lets a windowed Chrome on a residential address
      // through. That Chrome reads last, and only with the time a read needs.
      ...(endpoint ? [{ id: 'browser', recovers: (error: unknown) => answerableElsewhere(error)
          && budgetMs - (performance.now() - lookupStarted) >= WORKER_BROWSER_MIN_MS,
        run: ({ remainingMs, signal }: StepContext) => this.#browserResult(endpoint, number,
          Math.max(1, Math.floor(Math.min(BROWSER_TIMEOUT_MS, remainingMs))), signal) }] : []),
    ]);
  }

  async #apiResult(api: FedExApiClient, number: string, timeoutMs: number, signal: AbortSignal): Promise<CarrierResult> {
    const result = parseFedExApiResponse(await api.track(number, signal, timeoutMs), number);
    result.tracking_url = fedexTrackingUrl(number);
    result.tracking_source = 'official-api-response';
    return withScanEvidence(result);
  }

  /**
   * A real browser loads the page and makes the tracking call itself; the
   * service hands that reply back. The browser's session is never replayed
   * over plain HTTP: the edge accepts the call only from the session it
   * validated. The page the browser rendered only tells a challenge apart.
   */
  async #trawlResult(trawl: TrawlClient, number: string, timeoutMs: number, signal: AbortSignal,
    route: 'default' | TrialRoute = 'default', observed: (family: 'IPv4' | 'IPv6' | 'unknown') => void = () => {},
    observeProof: (proof: JsonObject) => void = () => {}, lease: RetryRouteLease | null = null): Promise<CarrierResult> {
    const page = await trawl.scrape({
      url: fedexTrackingUrl(number),
      skipHttp: true,
      maxTier: 3,
      maxTimeout: timeoutMs,
      captureResponses: [TRACK_API],
      settleTimeout: SETTLE_TIMEOUT_MS,
      // The retry worker carries no more than this for the lookup, and nothing once it has replied.
      ...(lease ? { lease: lease.id, byteAllowance: lease.allowanceBytes } : {}),
    }, {
      provider: 'TRAWL while fetching FedEx',
      timeoutMs,
      maxBytes: MAX_BYTES,
      fetcher: this.#fetcher,
      signal,
    });
    if (route !== 'default') {
      // The worker names its own route; a reply from the other one, or without tunnels to both hosts, is no evidence.
      const proof = page.raw.fedexEgress;
      if (isRecord(proof)) observeProof(proof);
      if (!isRecord(proof) || proof.route !== route || !Number.isSafeInteger(proof.pageConnections)
        || Number(proof.pageConnections) < 1 || !Number.isSafeInteger(proof.apiConnections) || Number(proof.apiConnections) < 1) {
        throw new TransportError('FedEx', `The retry service did not verify ${route} tracking connections`, { reason: `${route}_unverified` });
      }
    }
    return this.#capturedResult(number, page.capturedResponses, page.html, 'TRAWL', route === 'default' ? observed : undefined);
  }

  /**
   * The same page in a private windowed Chrome, on that Chrome's own address: the page makes the tracking call
   * and the Chrome's network hands its reply back.
   */
  async #browserResult(endpoint: string, number: string, timeoutMs: number, signal: AbortSignal): Promise<CarrierResult> {
    const read = await readInBrowser(endpoint, fedexTrackingUrl(number), TRACK_API, signal, timeoutMs);
    return this.#capturedResult(number, read.replies, read.html, 'The browser');
  }

  /** The answer in the replies a browser captured from the page's tracking call, oldest first, else in what the page rendered. */
  #capturedResult(number: string, captured: readonly TrackingReply[], html: string, source: 'TRAWL' | 'The browser',
    observed?: (family: 'IPv4' | 'IPv6' | 'unknown') => void): CarrierResult {
    let captureError: Error | undefined;
    // Newest first: a later reply is the page's final answer.
    const responses = captured.slice(-MAX_CAPTURED).reverse();
    for (const [index, entry] of responses.entries()) {
      if (entry.url !== TRACK_API) continue;
      if (observed) {
        const family = entry.headers['x-trawl-network-family'];
        observed(family === 'IPv4' || family === 'IPv6' ? family : 'unknown');
      }
      if (entry.status === 0 && entry.error === 'fedex-tracking-request-failed') {
        throw new TransportError('FedEx', 'FedEx tracking request did not complete');
      }
      // The page shell can load normally while its tracking API is rejected.
      // Preserve that failure instead of reporting a missing capture or falling
      // back to an older successful reply from the same page.
      if (entry.status === 401 || entry.status === 403) {
        throw new ChallengeError('FedEx', 'FedEx rejected the browser tracking request', { status: entry.status, reason: 'api_denied' });
      }
      if (entry.status === 429) {
        const header = entry.headers['retry-after'] ?? entry.headers['Retry-After'];
        const delay = header && /^\d+(?:\.\d+)?$/.test(header) ? Number(header) * 1000
          : header ? Date.parse(header) - Date.now() : NaN;
        throw new RateLimitedError('FedEx', Number.isFinite(delay) ? Math.max(0, delay) : undefined);
      }
      if (entry.status >= 500) throw new UpstreamHttpError('FedEx', entry.status);
      if (entry.status >= 400) {
        throw new TransportError('FedEx', `FedEx tracking API returned HTTP ${entry.status}`, { status: entry.status });
      }
      if (entry.status !== 200) continue;
      if (entry.truncated || entry.body === null) {
        captureError = new SchemaError('FedEx', 'FedEx tracking response could not be read completely');
        break;
      }
      try {
        const payload: unknown = JSON.parse(entry.body);
        const result = this.#structuredResult(number, payload);
        // A later status can omit scans that this same lookup already received.
        // It keeps that history only when it still fits the newer status and clock.
        if (result.summary_only === true) {
          const qualifier = (data: unknown): unknown => {
            try {
              return isRecord(data) && isRecord(data.output) && Array.isArray(data.output.packages)
                ? pageShipment(data.output.packages.filter(isRecord), number, Date.now())?.trackingQualifier : undefined;
            } catch { return undefined; }
          };
          const currentQualifier = qualifier(payload);
          for (const earlier of responses.slice(index + 1)) {
            if (typeof currentQualifier !== 'string' || !currentQualifier.trim()) break;
            if (earlier.url !== TRACK_API || earlier.status !== 200 || earlier.truncated || earlier.body === null) continue;
            try {
              const prior: unknown = JSON.parse(earlier.body);
              if (qualifier(prior) !== currentQualifier) continue;
              const filled = fillPartialAnswer('fedex', number, result, this.#structuredResult(number, prior));
              if (filled) return filled;
            } catch { /* An earlier unreadable reply supplies no history. */ }
          }
        }
        return withScanEvidence(result);
      } catch (error) {
        if (error instanceof InputRequiredError) throw error;
        // An unreadable or unrelated reply; the rendered page may still name a challenge.
        captureError ??= error instanceof SyntaxError
          ? new SchemaError('FedEx', 'FedEx returned unreadable tracking JSON', { cause: error })
          : error instanceof Error ? error : new SchemaError('FedEx', 'FedEx returned invalid tracking data', { cause: error });
        break;
      }
    }
    if (parseFedExTrackingHtml(html) === 'challenged') {
      throw new ChallengeError('FedEx', 'FedEx challenged the browser tracking session', { cause: captureError });
    }
    if (captureError) throw captureError;
    throw new TransportError('FedEx', `${source} did not capture the FedEx tracking response`, { cause: captureError });
  }

  #structuredResult(number: string, payload: unknown): CarrierResult {
    const result = parseFedExTrackingResponse(payload, number);
    result.tracking_url = fedexTrackingUrl(number);
    result.tracking_source = 'structured-web-response';
    return result;
  }
}

const TRIALS = new WeakMap<RetryRouteTrialStore, Map<string, RetryRouteTrial>>();

/**
 * The retry trial `FEDEX_RETRY_TRIAL` names, kept in the host's store, or null without
 * either. One instance per store and settings, however many adapters the host builds,
 * so that every lookup of the process counts against the same limits.
 */
export function fedexRetryTrial(env: Readonly<Record<string, string | undefined>>,
  store: RetryRouteTrialStore | undefined): RetryRouteTrial | null {
  const id = env.FEDEX_RETRY_TRIAL?.trim();
  if (!id || !store) return null;
  const setting = (name: string, fallback: number) => {
    const value = env[name]?.trim();
    return value ? Number(value) : fallback;
  };
  const options = {
    id,
    targetAttempts: setting('FEDEX_RETRY_TRIAL_ATTEMPTS', 100),
    maxResidentialBytes: setting('FEDEX_RETRY_TRIAL_RESIDENTIAL_BYTES', 250_000_000),
    durationMs: setting('FEDEX_RETRY_TRIAL_HOURS', 48) * 3_600_000,
    allowanceBytes: setting('FEDEX_RETRY_TRIAL_ALLOWANCE_BYTES', 10_000_000),
    marginBytes: setting('FEDEX_RETRY_TRIAL_MARGIN_BYTES', 1_000_000),
  };
  const key = JSON.stringify(options);
  let trials = TRIALS.get(store);
  if (!trials) TRIALS.set(store, trials = new Map<string, RetryRouteTrial>());
  let trial = trials.get(key);
  if (!trial) trials.set(key, trial = new RetryRouteTrial({ ...options, store }));
  return trial;
}

export const adapter: AdapterFactory = (environment) => {
  const api = fedexApiCredentials(environment.env);
  const browserEndpoint = environment.env.FEDEX_BROWSER_WS_ENDPOINT?.trim() || null;
  const tracker = new FedExTracker({
    fetcher: environment.fetcher,
    trawl: environment.trawl,
    residentialTrawl: environment.trawlRoutes?.['fedex-residential'] ?? null,
    residentialRetryShare: envPercent(environment.env, 'FEDEX_RESIDENTIAL_RETRY_PERCENT', 50) / 100,
    datacenterTrawl: environment.trawlRoutes?.['fedex-datacenter'] ?? null,
    retryTrial: fedexRetryTrial(environment.env, environment.retryTrialStores?.['fedex-retry']),
    firstRoute: envChoice(environment.env, 'FEDEX_FIRST_ROUTE', ['default', 'datacenter'], 'default'),
    api,
    browserEndpoint,
    recorder: environment.recorder,
  });
  return {
    id: 'fedex', recordsSteps: true, plannedScans: true,
    // FedEx's own API when the deployment has keys for it, then the browser service, then the
    // private Chrome when the deployment has one; universal recovery belongs to the caller.
    steps: [...(api ? ['api'] : []), 'trawl', ...(browserEndpoint ? ['browser'] : [])],
    track: (input, context) => tracker.fetch(input.number, context),
    recognizeWithBrowser: (number, context) => recognizeFromBrowserLookup(() => tracker.fetch(number, context)),
  };
};
