
import { load, type CheerioAPI } from '../../core/transport/html.js';
import makeFetchCookie from 'fetch-cookie';
import { DateTime } from 'luxon';
import { CookieJar } from 'tough-cookie';
import { lookupBudget, type AdapterFactory, type LookupBudget, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import { sinceLastRound } from '../../core/result/courier.js';
import { signerOrSpot } from '../../core/result/signer.js';
import { eventPoint, type CarrierEvent, type CarrierResult, type EventPoint } from '../../core/result/index.js';
import type { ClassifiedStatus } from '../../core/status/index.js';
import { announcedReturn, returnLegStage } from '../../core/status/returnLeg.js';
import { isValidS10TrackingNumber } from '../../core/detection/index.js';
import {
  countryCode, countryTimeZone, isoTime, mislabeledLocalTime, timeZoneCountry, type ParsedTime,
} from '../../core/time/index.js';
import {
  cleanScalar,
  decodeText,
  fetchBounded,
  parseJsonBytes,
  UpstreamHttpError,
} from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { airportTimeZone } from '../../places/index.js';
import { exchangeCodeCountry } from './office.js';
import { classifyIndiaPostEvent, indiaPostEventText, indiaPostGoesBack, RETURN_STARTS } from './status.js';

// Protocol provenance (inspected 2026-09-01):
// https://github.com/bivu-m/njs-tracker-scraper
// MySpeedPost currently exposes its tracking form as a Livewire component at
// /track and completes the asynchronous lookup through /livewire/update.
const TRACKING_PAGE = 'https://myspeedpost.com/track';
const LIVEWIRE_UPDATE = 'https://myspeedpost.com/livewire/update';
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 750;
const DEFAULT_MAX_POLL_ATTEMPTS = 10;
// MySpeedPost serves its last sync until someone presses Refresh: one parcel
// kept an 11-day-old "Item Booked" while it reached export customs.
const REFRESH_AFTER_MS = 30 * 60_000;
const USER_TIMEZONE = 'Europe/Zurich';
// The zone of every Indian office, and the one MySpeedPost labels all clocks in.
const INDIA_ZONE = 'Asia/Kolkata';
const MAX_RESPONSE_BYTES = 2_000_000;
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) '
  + 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';

export { classifyIndiaPostEvent };

type Taker = Pick<CarrierResult, 'signed_by' | 'delivery_note'>;

interface ParsedEvent {
  event: CarrierEvent;
  taker: Taker;
  classified: ClassifiedStatus;
  timestamp: number;
  index: number;
}

interface TrackComponent {
  snapshot: string;
  data: JsonObject;
  status: string;
}

interface LivewireUpdate {
  component: TrackComponent;
  effects: JsonObject;
}

interface IndiaPostTrackerOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  /** The pause between polls of track91's worker. */
  workerPollIntervalMs?: number;
  fetcher?: typeof fetch;
  now?: () => Date;
}

// India Post sends ids and pincodes as numbers as often as strings, so the
// number-tolerant `cleanScalar` is used throughout instead of `clean`.
const clean = cleanScalar;

/** MySpeedPost answered with a Cloudflare challenge or a Turnstile check, not with a shipment answer. */
export class IndiaPostChallengeError extends ChallengeError {
  constructor(message = 'India Post tracking returned a browser challenge') {
    super('India Post', message);
    this.name = 'IndiaPostChallengeError';
  }
}

export function normalizeIndiaPostTrackingNumber(raw: string): string {
  const value = raw.toLocaleUpperCase('en-US').replace(/[\s.-]/g, '');
  if (!/^[A-Z]{2}\d{9}IN$/.test(value) || !isValidS10TrackingNumber(value)) {
    throw new InvalidInputError('India Post', 'India Post tracking requires a valid 13-character S10 number ending in IN');
  }
  return value;
}

export function indiaPostTrackingUrl(raw: string): string {
  const url = new URL(TRACKING_PAGE);
  url.searchParams.set('n', normalizeIndiaPostTrackingNumber(raw));
  url.searchParams.set('sync', 'true');
  return url.toString();
}

function parseTrackingRequest(html: string): JsonObject {
  const $ = load(html);
  for (const element of $('[tracking-request]').toArray()) {
    const serialized = $(element).attr('tracking-request');
    if (!serialized) continue;
    try {
      const payload: unknown = JSON.parse(serialized);
      if (isRecord(payload) && Array.isArray(payload.tracking_events)) return payload;
    } catch {
      // Keep looking in case an unrelated component owns the malformed attribute.
    }
  }
  throw new SchemaError('India Post', 'India Post returned an invalid tracking history');
}

// India Post's code for a flight leaving, in `event_type`. The wording beside
// it changes: one row read "Aircraft Departure", then "UPLIFT".
const TAKE_OFF_CODE = 'AircraftTakeOff';
// Its code for the mail handed to the airport for that flight, and the wording track91 gives as its code.
const HAND_OVER_CODES = new Set(['HandedOverToAirportFacility', 'Handed over to Airport facility by Airlines']);
// Its codes for that flight's landing ("Aircraft arrival in Transit country", which track91 gives as its
// code, or "TRANSPORT_LEG_COMPLETED" in the replies that give India Post's own codes), at the take-off's office.
const LANDING_CODES = new Set(['AircraftArrived', 'Aircraft arrival in Transit country', 'TransportLegCompleted']);
// In those replies the hand-over is a receipt ("RECEIVED") whose flight remark leaves from the office.
const RECEIPT_CODE = 'ItemReceived';
// Its code for the mail loaded for a flight, at the take-off's office with that flight's remark.
const LOADED_CODE = 'Loaded';
// The label a take-off's wall clock arrives under; any other offset is kept.
const UTC_LABEL = /(?:Z|[+-]00:?00)$/i;
// How far past MySpeedPost's sync of a reply a row labelled UTC may fall and still be read so.
const SYNC_LEEWAY_MS = 5 * 60_000;

// Only verified names are expanded; other airport codes stay as the carrier wrote them.
const AIRPORT_PLACES: Readonly<Record<string, { name: string; country: string }>> = {
  BOM: { name: 'Mumbai Airport', country: 'India' },
  DEL: { name: 'Delhi Airport', country: 'India' },
  FRA: { name: 'Frankfurt Airport', country: 'Germany' },
  CDG: { name: 'Paris Charles de Gaulle Airport', country: 'France' },
};

function officeAirport(office: string): string | undefined {
  return /^Office - ([A-Z]{3})\b/.exec(office)?.[1];
}

/** A flight's number and route, from a remark naming the office's airport as the origin. */
function flightRoute(remarks: unknown, office: string): RegExpExecArray | null {
  const match = /^Flight No:\s*([A-Z0-9]{2}\d{1,4}[A-Z]?)\s*\(From ([A-Z]{3}) To ([A-Z]{3})\)$/.exec(clean(remarks, 500));
  return match && match[2] === officeAirport(office) ? match : null;
}

function flightDetails(providerCode: string, remarks: unknown, office: string): { description: string; airport: string } | null {
  if (providerCode !== TAKE_OFF_CODE && providerCode !== 'MailArrived') return null;
  const match = flightRoute(remarks, office);
  if (!match) return null;
  const airport = (code: string) => AIRPORT_PLACES[code] ? `${AIRPORT_PLACES[code].name} (${code})` : code;
  const departed = providerCode === TAKE_OFF_CODE;
  // MailArrived retains the sending office. Its flight route names the arrival airport.
  return {
    description: `Flight ${match[1]} ${departed ? 'departed' : 'arrived'}: ${airport(match[2]!)} → ${airport(match[3]!)}`,
    airport: match[departed ? 2 : 3]!,
  };
}

/**
 * What a row's remark adds to its wording: who took the item, or why it was not delivered. Most remarks repeat
 * the event, as its code or its words, or give a flight, which `flightDetails` reads.
 */
function remarkNote(row: JsonObject): string {
  const remark = clean(row.remarks, 300);
  const key = (value: unknown) => clean(value, 300).toLocaleLowerCase('en-US').replace(/[^a-z0-9]+/g, '');
  if (/^Flight No:/i.test(remark) || /^[^\s_]+(?:_[^\s_]+)+$/.test(remark) || /^(?:n\/?a|nil|none|null|ok)$/i.test(remark)
    || !/[A-Za-z]/.test(remark)) return '';
  return [row.event, row.event_type, indiaPostEventText(clean(row.event))].some((value) => key(value) === key(remark)
    // "Item Delivered(Addressee)" with the remark "Delivered".
    || (key(remark) === 'delivered' && key(value).includes('delivered'))) ? '' : remark;
}

/**
 * Who a delivery's remark says took the item, or where it was left: "Received by Example", "Article Delivered to
 * Example". One letter alone or repeated ("ccc") is typed to fill the field.
 */
function remarkTaker(remark: string): Taker {
  const taker = /^(?:(?:received|signed(?: for)?|taken) by|(?:article )?delivered to)[\s:-]+(.{1,80})$/i.exec(remark)?.[1]?.trim() ?? '';
  return /^(.)\1*$/iu.test(taker) ? {} : signerOrSpot(taker);
}

/**
 * The zone a take-off or airport hand-over row's clock is kept in. Its
 * `tracked_at` is the airport's wall clock under a UTC label, to the minute: a
 * take-off was seen recorded hours before its labelled time, and a hand-over
 * at Delhi's office of exchange labelled 09:57Z came after its flight took off
 * at 14:05 there. A take-off's office names the airport first, as in
 * "Office - DEL 00000000"; a hand-over names the office of exchange, on India's
 * clock. The destination's hand-over, after the last flight's arrival, is
 * filed under the first leg's office ([`destinationHandOverZones`]). A landing keeps the take-off's office and is on the clock of
 * the airport its flight's route lands at: read as UTC, a Zurich–Boston flight landed
 * three hours after take-off; on Boston's clock it took the flight's length. The mail's loading
 * for a flight, at the take-off's office with its route, is on that airport's clock too: read as
 * UTC, a bag was loaded over an hour after its flight took off from that airport. Null for every
 * other row, for an airport the gazetteer does not know and for a value not labelled UTC:
 * those are read as any row is.
 */
function airportClockZone(providerCode: string, office: string, trackedAt: string, remarks: unknown = null): string | null {
  if (!UTC_LABEL.test(trackedAt)) return null;
  if (LANDING_CODES.has(providerCode)) {
    const landing = flightRoute(remarks, office)?.[3];
    return landing ? airportTimeZone(landing) : null;
  }
  const handOver = HAND_OVER_CODES.has(providerCode) || exchangeReceipt(providerCode, office, remarks);
  const loaded = providerCode === LOADED_CODE && flightRoute(remarks, office) !== null;
  if (providerCode !== TAKE_OFF_CODE && !handOver && !loaded) return null;
  const airport = officeAirport(office);
  if (airport) return airportTimeZone(airport);
  return handOver && office ? exchangeZone(office) : null;
}

/** A receipt at an office of exchange for a flight leaving from it: "Flight No: … (From CHZRH To USJFK)" at "Office - CHZRH". */
function exchangeReceipt(providerCode: string, office: string, remarks: unknown): boolean {
  if (providerCode !== RECEIPT_CODE) return false;
  const from = /^Flight No:\s*[A-Z0-9]{2}\d{1,4}[A-Z]?\s*\(From ([A-Z]{5}[A-Z\d]?) To [A-Z]{5}[A-Z\d]?\)$/.exec(clean(remarks, 500))?.[1];
  return Boolean(from) && office.replace(/^Office - /, '').replace(/ \d+$/, '') === from;
}

/**
 * The clock of the office of exchange a hand-over names. An Indian office, by its name or its UPU
 * code, keeps India's. One abroad named by its UPU code ("Office - CHZRH") keeps its airport's or
 * its country's: Zurich's hand-overs for a Zurich–New York flight carry the wall clock its
 * take-off there does. Null for an office abroad whose clock is unknown, read as labelled.
 */
function exchangeZone(office: string): string | null {
  const code = office.replace(/^Office - /, '').replace(/ \d+$/, '');
  const country = exchangeCodeCountry(code);
  if (!country || country === 'IN') return INDIA_ZONE;
  return airportTimeZone(code.slice(2, 5)) ?? countryTimeZone(country);
}

/**
 * The clock of the destination's hand-over to the airport facility, which MySpeedPost files under the office of
 * exchange and route of the parcel's first flight ("Office - INBOM", "From INBOM To SGSIN"): the wall clock of the
 * airport the last flight landed at, under a UTC label to the minute. Read on that clock, it comes after the landing
 * of another flight than its own, and its office would put it on India's clock or none: on India's, a hand-over after
 * a Singapore–Auckland flight came before Auckland's office of exchange received the bag on its own clock, but on
 * Auckland's it follows the landing. The landing of its own flight counts once India's clock would put the hand-over
 * after that flight left: a direct Delhi–New York flight's came in mid-flight. The latest such landing gives the
 * clock. Null for every other row.
 */
function destinationHandOverZones(rows: readonly JsonObject[]): (string | null)[] {
  const landings = rows.flatMap((row) => {
    const code = clean(row.event_type, 100);
    const office = clean(row.office, 120);
    const trackedAt = clean(row.tracked_at, 100);
    const flight = LANDING_CODES.has(code) ? flightRoute(row.remarks, office)?.[1] : undefined;
    const zone = flight ? airportClockZone(code, office, trackedAt, row.remarks) : null;
    const at = zone && zone !== INDIA_ZONE ? mislabeledLocalTime(trackedAt, zone, 100)?.timestamp : null;
    return flight && zone && at ? [{ flight, zone, at }] : [];
  });
  const takeOffs = rows.flatMap((row) => {
    const office = clean(row.office, 120);
    const trackedAt = clean(row.tracked_at, 100);
    const flight = clean(row.event_type, 100) === TAKE_OFF_CODE ? flightRoute(row.remarks, office)?.[1] : undefined;
    const zone = flight ? airportClockZone(TAKE_OFF_CODE, office, trackedAt) : null;
    const at = zone ? mislabeledLocalTime(trackedAt, zone, 100)?.timestamp : null;
    return flight && at ? [{ flight, at }] : [];
  });
  return rows.map((row) => {
    const office = clean(row.office, 120);
    const trackedAt = clean(row.tracked_at, 100);
    const code = clean(row.event_type, 100);
    if (!landings.length || !HAND_OVER_CODES.has(code) || !UTC_LABEL.test(trackedAt)) return null;
    const own = airportClockZone(code, office, trackedAt);
    if (own && own !== INDIA_ZONE) return null;
    const flight = /^Flight No:\s*([A-Z0-9]{2}\d{1,4}[A-Z]?)\b/.exec(clean(row.remarks, 500))?.[1];
    const left = takeOffs.filter((takeOff) => takeOff.flight === flight);
    const inIndia = mislabeledLocalTime(trackedAt, INDIA_ZONE, 100)?.timestamp ?? Number.NaN;
    const flown = left.length > 0 && left.every((takeOff) => inIndia > takeOff.at);
    const after = landings.filter((landing) => (landing.flight !== flight || flown) && landing.at % 60_000 === 0
      && (mislabeledLocalTime(trackedAt, landing.zone, 100)?.timestamp ?? Number.NaN) > landing.at);
    return after.sort((left, right) => right.at - left.at)[0]?.zone ?? null;
  });
}

// Its code for a bag's unloading, "Bag unloaded at destination Airport".
const UNLOADING_CODE = 'BagUnloaded';
// The bag's rows the airline reports with a hand-over: its unloading and its receipt.
const HAND_OVER_REPORT_CODES = new Set([UNLOADING_CODE, 'ItemReceived']);

/**
 * The clock of the rows the airline reports with a hand-over on a known clock: a bag's
 * unloading or receipt labelled UTC to the minute, at most a minute from the hand-over, at its
 * office or at an airport on its clock. They come on the hand-over's clock: beside Delhi's
 * hand-over hours before the flight, an unloading "at destination Airport" read as UTC came
 * after the flight left Delhi and before it could land. A hand-over at the destination has the clock
 * `destinationHandOverZones` gives it. Null for every other row.
 */
function handOverReportZones(rows: readonly JsonObject[], destinations: readonly (string | null)[]): (string | null)[] {
  const fields = rows.map((row) => ({ code: clean(row.event_type, 100), office: clean(row.office, 120),
    trackedAt: clean(row.tracked_at, 100), at: isoTime(row.tracked_at, INDIA_ZONE, 100)?.timestamp ?? Number.NaN }));
  const handOvers = fields.flatMap(({ code, office, trackedAt, at }, index) => {
    const zone = HAND_OVER_CODES.has(code) ? destinations[index] ?? airportClockZone(code, office, trackedAt) : null;
    return zone && Number.isFinite(at) ? [{ zone, office, at }] : [];
  });
  return fields.map(({ code, office, trackedAt, at }) => {
    if (!HAND_OVER_REPORT_CODES.has(code) || !office || !UTC_LABEL.test(trackedAt) || !Number.isFinite(at) || at % 60_000) return null;
    const airport = officeAirport(office);
    return handOvers.find((handOver) => Math.abs(handOver.at - at) <= 60_000
      && (airport ? airportTimeZone(airport) === handOver.zone : office === handOver.office))?.zone ?? null;
  });
}

/**
 * An office and its PIN, as a scan's location. India Post writes "Office -" and
 * at most a code ("Office - 00000001", "Office - FRA") for an office it does
 * not name: the code is left out, and so is the PIN when the code names an
 * airport abroad, as the office of exchange there carries an Indian office's
 * PIN. An office of exchange's UPU code ("Office - DEFRAA", "Office - DEFRA"),
 * which can also come bare ("INMAAB"), opens with its country and one of its
 * airports or cities ("RUMOWA"), and is left out the same way. An office it
 * names after "Office - " keeps its name without it, one word of five or six
 * letters too ("KANPUR", "PATNA"). A PIN starting with 9 is the Army Postal Service's, which India
 * Post also gives foreign mail, and places no office. `app.ts` reads a location
 * stored with "Office - " or a bare code as this one.
 */
function officeLocation(office: string, pincode: string): string {
  const pin = /^[1-8]/.test(pincode) ? pincode : '';
  const exchange = exchangeCodeCountry(office.replace(/^Office - /, '').replace(/ \d+$/, ''));
  if (exchange) return exchange === 'IN' ? pin : '';
  const code = /^Office -(?: ([A-Z]{3}))?(?: \d+)?$/.exec(office);
  if (!code) return [office.replace(/^Office - /, ''), pin].filter(Boolean).join(' ');
  const country = code[1] ? airportCountry(code[1]) : 'IN';
  return country === 'IN' ? pin : '';
}

/**
 * The office's point from MySpeedPost's pincode directory. It is looked up by
 * pincode, not by office: "KOLKATA FOREIGN LCAO 900056" comes back as an office
 * in Delhi. Only a verified entry for the scan's own office is kept.
 */
function officePoint(rawEvent: JsonObject, office: string): EventPoint | null {
  const info = rawEvent.pincode_info;
  if (!isRecord(info) || info.is_verified !== true) return null;
  const name = (value: unknown) => clean(value, 120).toLocaleUpperCase('en-US').replace(/[^A-Z0-9]+/g, ' ').trim();
  if (!office || name(info.office_name) !== name(office)) return null;
  const point = eventPoint(info.latitude, info.longitude);
  // India's mainland and islands; anything else is a bad directory entry.
  if (!point || point.latitude < 6 || point.latitude > 37 || point.longitude < 68 || point.longitude > 98) return null;
  return point;
}

interface Destination {
  code: string | null;
  name: string;
  /** For a destination only the flights show, with no arrival there relayed: when the take-off bound for it left. */
  departed?: number;
}

/**
 * A value on one of MySpeedPost's booking cards: a heading, then label and
 * value pairs. The cards are absent when MySpeedPost has no booking details.
 * A longer value is dropped rather than cut.
 */
function cardValue($: CheerioAPI, heading: string, label: string, max: number): string {
  const card = $('h3').filter((_, element) => clean($(element).text(), 40) === heading).first().closest('[x-data]');
  for (const element of card.find('p').toArray()) {
    if (clean($(element).text(), 40).toLowerCase() !== label) continue;
    const value = clean($(element).next('p').text(), max + 1);
    return value.length <= max ? value : '';
  }
  return '';
}

/** The country on the Destination card. */
function destinationOf($: CheerioAPI): Destination | null {
  const name = cardValue($, 'Destination', 'country', 80);
  return /^\p{L}[\p{L} .,'()&-]*$/u.test(name) ? { code: countryCode(name), name } : null;
}

/**
 * Where the item goes. At home it is the card's district and state, as its office is the post office that delivers.
 * Abroad the office is the recipient's own town, with its postcode when it has one and the country, which the result
 * names apart, after it.
 */
function placeOf($: CheerioAPI, destination: Destination | null): string {
  if (!destination) return '';
  if (destination.code === 'IN') {
    return ['city / district', 'state'].map((label) => cardValue($, 'Destination', label, 80)).filter((value) => /\p{L}/u.test(value)).join(', ');
  }
  const parts = cardValue($, 'Destination', 'destination office', 160).split(/\s*,\s*/).filter(Boolean);
  if (parts.at(-1)?.toLowerCase() === destination.name.toLowerCase()) parts.pop();
  return parts.join(', ');
}

/** The product India Post booked the item as, such as "Inland Speed Post". */
function articleTypeOf($: CheerioAPI): string {
  const value = cardValue($, 'Consignment Details', 'article type', 80);
  return /^\p{L}[\p{L}\d .,'()&/-]*$/u.test(value) ? value : '';
}

// UPU's marks for a scan by the destination's post ("Item received at office
// of exchange (Inb)") and by the origin's ("Transfer to OOE (Otb)"). Another
// reply for the same item can carry bare codes ("ITEM_RECEIVE") instead.
const INBOUND = /\(Inb\)/i;
const OUTBOUND = /\(Otb\)/i;
// India Post's code for a transfer to the office of exchange, in either reply.
const TRANSFER_CODE = 'ItemTransfered';
// The codes of a bag's arrival, with the flight's route in the remark.
const ARRIVAL_CODES = new Set(['MailArrived', 'BagUnloaded']);

/** The airport a flight relayed on an arrival row lands at. */
function arrivalAirport(row: JsonObject): string | null {
  return ARRIVAL_CODES.has(clean(row.event_type, 100)) ? flightRoute(row.remarks, clean(row.office, 120))?.[3] ?? null : null;
}

function airportCountry(airport: string): string | null {
  const place = AIRPORT_PLACES[airport];
  return place ? countryCode(place.country) : timeZoneCountry(airportTimeZone(airport) ?? '');
}

/**
 * Rows the destination's post scanned abroad, which India Post relays with
 * the office's wall clock labelled as India's. They start with an inbound
 * mark or with a flight's arrival in the destination country, whichever is
 * labelled first, so a reply in bare codes picks the same rows as one in
 * prose. For a destination only the flights show, with no arrival there
 * relayed, they start when the take-off bound for it left (`flownTo`). Flight
 * rows keep their own reading. An outbound mark, a transfer to the office of
 * exchange or an arrival in another country after that starts a way back,
 * which may be in India again, so it and what follows keep India's clock.
 * Take-offs are not compared by label: their labels are airport clocks.
 */
function scannedAbroad(events: readonly JsonObject[], destination: Destination | null): Set<number> {
  const abroad = new Set<number>();
  if (!destination || destination.code === 'IN') return abroad;
  const marked = (row: JsonObject, mark: RegExp) => mark.test(clean(row.event)) || mark.test(clean(row.remarks));
  const code = (row: JsonObject) => clean(row.event_type, 100);
  const labelled = events.map((row) => isoTime(row.tracked_at, INDIA_ZONE, 100)?.timestamp ?? Number.NaN);
  // The country each arrival row lands in: '' where the airport's is unknown.
  const landed = events.map((row) => {
    const airport = arrivalAirport(row);
    return airport === null ? null : airportCountry(airport) ?? '';
  });
  const entered = Math.min(destination.departed ?? Infinity, ...events.flatMap((row, index) => (
    marked(row, INBOUND) || (destination.code !== null && landed[index] === destination.code) ? [labelled[index]!] : [])));
  const wayBack = Math.min(...events.flatMap((row, index) => (labelled[index]! > entered && (
    marked(row, OUTBOUND) || code(row) === TRANSFER_CODE || (landed[index] && landed[index] !== destination.code))
    ? [labelled[index]!] : [])));
  events.forEach((row, index) => {
    if (labelled[index]! >= entered && labelled[index]! < wayBack && landed[index] === null
      && code(row) !== TAKE_OFF_CODE) abroad.add(index);
  });
  return abroad;
}

/**
 * A clock relayed from abroad, read in the destination's zone when the
 * country keeps one. Elsewhere it stays an offset-less wall time: India's
 * label would place it hours off, and the office's zone is unknown.
 */
function foreignClock(trackedAt: unknown, zone: string | null): { time: ParsedTime } | { local: string; timestamp: number } | null {
  const labelled = isoTime(trackedAt, INDIA_ZONE, 100);
  if (!labelled) return null;
  const wall = DateTime.fromMillis(labelled.timestamp, { zone: INDIA_ZONE })
    .toISO({ includeOffset: false, suppressMilliseconds: true });
  if (!wall) return null;
  const time = zone ? isoTime(wall, zone) : null;
  // The local wall time still orders the row among India's labels.
  return time ? { time } : zone ? null : { local: wall, timestamp: labelled.timestamp };
}

// MySpeedPost hands a lookup to track91, its operator's tracker, with a script
// that opens the number's page there. That page is another Livewire component:
// `submitTrackRequest` starts the lookup and `pollWorkerStatus` reads it until
// a result arrives. The page itself polls every five seconds.
const TRACK91_ORIGIN = 'https://track91.com';
const TRACK91_PAGE = `${TRACK91_ORIGIN}/india-post/track`;
const TRACK91_UPDATE = /^https:\/\/track91\.com\/livewire(?:-[a-z0-9]+)?\/update$/;
const DEFAULT_WORKER_POLL_INTERVAL_MS = 2_500;

function sameNumber(value: unknown): string {
  return clean(value, 64).toLocaleUpperCase('en-US').replace(/[\s.-]/g, '');
}

/** Whether an update's script effects open track91's page for this number. */
function handedToTrack91(effects: JsonObject, trackingNumber: string): boolean {
  if (!Array.isArray(effects.xjs)) return false;
  return effects.xjs.some((effect) => isRecord(effect) && Array.isArray(effect.params) && effect.params.some((param) => {
    if (typeof param !== 'string') return false;
    try {
      const url = new URL(param);
      return url.origin === TRACK91_ORIGIN && url.pathname === '/india-post/track'
        && sameNumber(url.searchParams.get('n')) === trackingNumber;
    } catch {
      return false;
    }
  }));
}

/** A Livewire snapshot value without its type tuples (`[value, { s: 'arr' }]`). */
function dehydrated(value: unknown): unknown {
  if (Array.isArray(value)) {
    if (value.length === 2 && isRecord(value[1]) && typeof value[1].s === 'string') return dehydrated(value[0]);
    return value.map(dehydrated);
  }
  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, dehydrated(item)])) : value;
}

// The raw codes whose rows MySpeedPost typed with a code the parser reads. track91 can word a
// reply in prose instead, where a take-off reads "Aircraft Departure".
const TRACK91_TYPES: Readonly<Record<string, string>> = {
  UPLIFT: TAKE_OFF_CODE,
  'Aircraft Departure': TAKE_OFF_CODE,
  MAIL_ARRIVED: 'MailArrived',
  TRANSFER_OOE: TRANSFER_CODE,
};
// A bag's arrival as track91 words it in prose, a reply whose rows keep MySpeedPost's
// wording as their code ("Send item to domestic location (Inb)").
const TRACK91_ARRIVALS = new Set(['Bag unloaded at destination Airport']);
const OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * track91's events as MySpeedPost's raw rows. It renders MySpeedPost's label in
 * the zone asked, so the instant goes back under UTC and a take-off or a scan
 * abroad is read as on MySpeedPost's own page. It gives no office PIN.
 */
function track91Rows(events: readonly unknown[]): JsonObject[] {
  return events.filter(isRecord).flatMap((event) => {
    const value = clean(event.tracked_at, 100);
    const time = OFFSET.test(value) ? DateTime.fromISO(value, { setZone: true }) : null;
    const code = clean(event.event, 100);
    if (!time?.isValid || !code) return [];
    return [{
      tracked_at: time.toUTC().toISO({ suppressMilliseconds: true }),
      event: code,
      event_type: TRACK91_TYPES[code] ?? code,
      office: clean(isRecord(event.location) ? event.location.address : '', 120),
      pincode: '',
      remarks: clean(event.remarks, 500),
    }];
  });
}

// A flight remark's route, from and to an airport or a UN/LOCODE ("AUSYD"),
// whose first two letters are the country.
const FLIGHT_TO = /^Flight No:\s*[A-Z0-9]{2}\d{1,4}[A-Z]?\s*\(From ([A-Z]{3,5}) To ([A-Z]{3}|[A-Z]{5})\)$/;

/** The country of a flight route's airport or UN/LOCODE. */
function routeCountry(place: string): string | null {
  return place.length === 5 ? place.slice(0, 2) : place.length === 3 ? airportCountry(place) : null;
}

/**
 * The destination the relayed flights show when MySpeedPost names none: the country
 * the last flight lands in, once a flight has left India, unless that is India (a
 * domestic flight, a way back). A take-off is timed on its airport's clock, an
 * arrival as labelled. A take-off names its next airport, which can be a hub, so
 * only the last flight says where the item went: with no arrival there relayed,
 * the destination's rows start when that flight took off, not at an earlier
 * take-off from India or from a hub. A hub may still be on the way, so the
 * country is not reported and its zone is not assumed: its rows keep their wall clock.
 */
function flownTo(rows: readonly JsonObject[]): Destination | null {
  const flights = rows.flatMap((row) => {
    const code = clean(row.event_type, 100);
    const takeOff = code === TAKE_OFF_CODE;
    const route = FLIGHT_TO.exec(clean(row.remarks, 500));
    if (!route || !(takeOff || ARRIVAL_CODES.has(code) || TRACK91_ARRIVALS.has(clean(row.event, 100)))) return [];
    const trackedAt = clean(row.tracked_at, 100);
    const zone = takeOff ? airportClockZone(code, clean(row.office, 120), trackedAt) : null;
    const at = (zone ? mislabeledLocalTime(trackedAt, zone, 100) : isoTime(trackedAt, INDIA_ZONE, 100))?.timestamp ?? Number.NaN;
    return Number.isFinite(at) ? [{ takeOff, from: routeCountry(route[1]!), to: routeCountry(route[2]!), at }] : [];
  });
  const last = flights.reduce<(typeof flights)[number] | null>((latest, flight) => (
    !latest || flight.at >= latest.at ? flight : latest), null);
  if (!last?.to || last.to === 'IN' || !flights.some(({ from, to }) => from === 'IN' && to && to !== 'IN')) return null;
  const arrived = flights.some((flight) => !flight.takeOff && flight.to === last.to);
  return { code: last.to, name: '', ...(arrived ? {} : { departed: last.at }) };
}

/**
 * Ground scans follow the most recent strictly earlier arrival, in the clock labels
 * of the feed. A new flight cannot redate scans recorded before it landed. Without
 * one, the rows `scannedAbroad` finds, by an inbound mark or after the flights'
 * destination (`flownTo`), keep their wall clock. Once the take-off bound for that
 * destination has left, an earlier arrival, at a hub or in India, no longer holds.
 */
function track91Abroad(rows: readonly JsonObject[]): Map<number, string | null> {
  const scans = rows.map((row, index) => {
    const code = clean(row.event_type, 100);
    const airport = FLIGHT_TO.exec(clean(row.remarks, 500))?.[2];
    const arrival = airport && (ARRIVAL_CODES.has(code) || TRACK91_ARRIVALS.has(clean(row.event, 100)));
    return { index, at: isoTime(row.tracked_at, INDIA_ZONE, 100)?.timestamp ?? NaN,
      arrival: arrival ? airport : null, ground: !airport && code !== TAKE_OFF_CODE };
  }).filter(scan => Number.isFinite(scan.at));
  const flown = flownTo(rows);
  const inbound = scannedAbroad(rows, flown ?? { code: null, name: '' });
  const departed = flown?.departed ?? Infinity;
  const zones = new Map<number, string | null>();
  let country: string | null = null;
  // At equal clocks an arrival only governs subsequent timestamps.
  scans.sort((a, b) => a.at - b.at || Number(Boolean(a.arrival)) - Number(Boolean(b.arrival)));
  for (const scan of scans) {
    if (scan.at >= departed) country = null;
    if (scan.arrival) country = routeCountry(scan.arrival);
    else if (scan.ground && country && country !== 'IN') zones.set(scan.index, countryTimeZone(country));
    else if (scan.ground && !country && inbound.has(scan.index)) zones.set(scan.index, null);
  }
  return zones;
}

/** The result track91's tracker holds once its worker has asked India Post. */
export function parseIndiaPostTrack91Result(value: unknown, trackingNumber: string): CarrierResult {
  const requested = normalizeIndiaPostTrackingNumber(trackingNumber);
  const result = dehydrated(value);
  if (!isRecord(result) || result.provider_code !== 'india-post' || sameNumber(result.tracking_number) !== requested) {
    throw new SchemaError('India Post', 'India Post returned a different shipment');
  }
  // A failed check holds no events: its worker's "Consignment Not Found" is MySpeedPost's
  // not-found, and any other failure says nothing about the shipment.
  if (result.success === false && (!Array.isArray(result.events) || result.events.length === 0)) {
    if (result.error_code === 'not_found' && result.latest_check_failed !== true) throw new NotFoundError('India Post');
    throw new IndeterminateError('India Post', 'India Post tracking ended without a history');
  }
  if (!Array.isArray(result.events)) throw new SchemaError('India Post', 'India Post returned invalid tracking events');
  const rows = track91Rows(result.events.slice(0, 500));
  if (rows.length === 0) throw new SchemaError('India Post', 'India Post returned no usable tracking events');
  // The destination's PIN; the address beside it is the delivering post office's, as `delivered_postal_code` is.
  const pin = isRecord(result.destination) ? clean(result.destination.postal_code, 16) : '';
  return indiaPostResult(rows, { destination: null, place: /^[1-9]\d{5}$/.test(pin) ? pin : '', service: '', syncedAt: result.tracked_at, inputTruncated: result.events.length > 500, abroad: track91Abroad(rows) });
}

/** track91's tracker component on its page or in an update, for this number. */
function track91Component(snapshot: unknown, trackingNumber: string): { snapshot: string; data: JsonObject } {
  let parsed: unknown = null;
  try {
    parsed = typeof snapshot === 'string' ? JSON.parse(snapshot) : null;
  } catch {
    // Reported below.
  }
  if (typeof snapshot !== 'string' || !isRecord(parsed) || !isRecord(parsed.data) || !isRecord(parsed.memo)
    || parsed.memo.name !== 'tracking.tracker') {
    throw new SchemaError('India Post', 'India Post returned invalid Livewire state');
  }
  if (sameNumber(parsed.data.trackingNumber) !== trackingNumber) throw new SchemaError('India Post', 'India Post returned a different shipment');
  return { snapshot, data: parsed.data };
}

export function parseIndiaPostTrackingHtml(
  html: string,
  trackingNumber: string,
): CarrierResult {
  const requested = normalizeIndiaPostTrackingNumber(trackingNumber);
  const $ = load(html);
  const returned = clean($('#consignment_search').first().attr('value'), 64)
    .toLocaleUpperCase('en-US')
    .replace(/[\s.-]/g, '');
  if (returned !== requested) throw new SchemaError('India Post', 'India Post returned a different shipment');

  const trackingRequest = parseTrackingRequest(html);
  if (trackingRequest.tracking_status !== 'Completed') {
    throw new SchemaError('India Post', 'India Post returned an incomplete tracking response');
  }
  if (!Array.isArray(trackingRequest.tracking_events)) {
    throw new SchemaError('India Post', 'India Post returned invalid tracking events');
  }
  const rawEvents = trackingRequest.tracking_events;
  const events = rawEvents.filter(isRecord);
  if (events.length !== rawEvents.length || events.length === 0) {
    throw new SchemaError('India Post', 'India Post returned invalid tracking events');
  }
  const destination = destinationOf($);
  const rows = events.slice(0, 500);
  // Without a Destination card, the flights' destination places the rows abroad on their wall clock.
  const zone = destination ? countryTimeZone(destination.code) : null;
  return indiaPostResult(rows, {
    destination,
    place: placeOf($, destination),
    service: articleTypeOf($),
    syncedAt: trackingRequest.synced_at,
    inputTruncated: events.length > 500,
    abroad: new Map([...scannedAbroad(rows, destination ?? flownTo(rows))].map(index => [index, zone])),
  });
}

/** A bare "Item Return", which can be the postman bringing the item back to its office for another round. */
const BARE_RETURN = /^Item Return(?: \(|$)/;

/**
 * The place, newest first, of the row that starts the item's way back to its sender, or -1. "Item Returned to Sender"
 * starts it unless the same office takes the item out again. A bare "Item Return" does once a later row is where the
 * item came from: at the office that booked it, in its sorting district (the PIN's first three digits), or at another
 * office it passed in another district than the return's. Another office alone can be the branch office that tries
 * next. A receipt that names the sender settles both.
 */
function indiaPostReturn(events: readonly CarrierEvent[]): number {
  const booked = [...events].reverse().find((event) => event.location)?.location ?? '';
  const district = (location = '') => /\b([1-8]\d{2})\d{3}$/.exec(location)?.[1];
  const bare = (event: CarrierEvent) => BARE_RETURN.test(event.description ?? '');
  const announced = (event: CarrierEvent) => RETURN_STARTS.has(event.provider_code ?? '') && (event.stage === 'exception' || bare(event));
  const toRecipient = (event: CarrierEvent) => event.stage === 'delivered' && /addressee/i.test(event.description ?? '');
  const receivedBySender = (start: CarrierEvent) => events.slice(0, events.indexOf(start)).reverse()
    .find((later) => later.stage === 'returned' || later.stage === 'delivered' || announced(later))?.stage === 'returned';
  const worded = announcedReturn(events, {
    starts: (event) => announced(event) && !bare(event),
    shows: (event, start) => (event === start ? receivedBySender(start) : Boolean(event.location && start.location && event.location !== start.location)),
    toRecipient,
  });
  const cameFrom = (start: CarrierEvent, location: string) => {
    const [here, there, home] = [district(start.location), district(location), district(booked)];
    if (start.location === booked) return false;
    return location === booked || Boolean(here && there && here !== there
      && (there === home || events.slice(events.indexOf(start) + 1).some((earlier) => earlier.location === location)));
  };
  const unworded = announcedReturn(events, {
    starts: (event) => announced(event) && bare(event),
    shows: (event, start) => (event === start ? receivedBySender(start) : Boolean(event.location && start.location && cameFrom(start, event.location))),
    toRecipient,
  });
  return Math.max(worded?.start ?? -1, unworded?.shown ? unworded.start : -1);
}

interface RowContext {
  destination: Destination | null;
  /** The recipient's town or postcode, as far as the reply says it. */
  place: string;
  service: string;
  syncedAt: unknown;
  inputTruncated: boolean;
  /** The rows the destination's post scanned, on its wall clock under India's label. */
  abroad: Map<number, string | null>;
}

/**
 * The clock of a bag's unloading at the airport its route ends at, once a flight has left for that
 * airport: the airport's own, under a UTC label to the minute. One reached MySpeedPost hours
 * before its labelled time, and its row names the office of exchange where the bag's route began.
 * A reply in bare codes gives the same arrival at the same digits as `MailArrived`.
 * The same row comes earlier too, for the unloading at the route's first airport, before
 * any flight has left for its last: that one keeps its label, as does one that would fall before the
 * take-off on the airport's clock. Null for every other row.
 */
function unloadingZones(rows: readonly JsonObject[]): (string | null)[] {
  const takeOffs = rows.flatMap((row) => {
    const office = clean(row.office, 120);
    const trackedAt = clean(row.tracked_at, 100);
    const code = clean(row.event_type, 100);
    const to = code === TAKE_OFF_CODE ? flightRoute(row.remarks, office)?.[3] : null;
    const zone = to ? airportClockZone(code, office, trackedAt) : null;
    const at = zone ? mislabeledLocalTime(trackedAt, zone, 100)?.timestamp : null;
    return to && at ? [{ to, at }] : [];
  });
  return rows.map((row) => {
    const trackedAt = clean(row.tracked_at, 100);
    if (!takeOffs.length || !UTC_LABEL.test(trackedAt)
      || !(ARRIVAL_CODES.has(clean(row.event_type, 100)) || TRACK91_ARRIVALS.has(clean(row.event, 100)))) return null;
    const end = FLIGHT_TO.exec(clean(row.remarks, 500))?.[2];
    // A UN/LOCODE's place is its airport's code where the two agree, as Sydney's do.
    const airport = end?.length === 5 ? end.slice(2) : end;
    const zone = airport ? airportTimeZone(airport) : null;
    const at = zone ? mislabeledLocalTime(trackedAt, zone, 100)?.timestamp : null;
    return zone && at && at % 60_000 === 0 && takeOffs.some((flight) => flight.to === airport && flight.at < at) ? zone : null;
  });
}

// The scans abroad that come under one code in a prose reply, another in bare codes, and their wording or raw code from
// track91. A scan abroad takes over the row stored under India's label by its code (`app.ts`), so each has one.
const SCAN_CODES: ReadonlyMap<string, string> = new Map([
  ['SendItemToDomestic', 'ItemDispatched'], ['Send item to domestic location (Inb)', 'ItemDispatched'], ['ITEM_DISPATCH', 'ItemDispatched'],
  ['Item received at office of exchange (Inb)', 'ItemReceived'], ['ITEM_RECEIVE', 'ItemReceived'],
  ['Item held at office of exchange (Inb)', 'ItemOnHold'], ['ITEM_HOLD', 'ItemOnHold'],
]);
const BAGGED = /^Item bagged$/i;
// The words for an event India Post does not name.
const UNNAMED_EVENT = 'Unknown Event';

/** The result from MySpeedPost's raw rows, as its page or track91 relays them. */
function indiaPostResult(rows: readonly JsonObject[], { destination, place, service, syncedAt: synced, inputTruncated, abroad }: RowContext): CarrierResult {
  const parsed: ParsedEvent[] = [];
  const seen = new Set<string>();
  const handedOver = destinationHandOverZones(rows);
  const reported = handOverReportZones(rows, handedOver);
  const unloaded = unloadingZones(rows);
  const syncedAt = isoTime(synced, 'UTC', 100);
  rows.forEach((rawEvent, index) => {
    const office = clean(rawEvent.office, 120);
    const providerCode = clean(rawEvent.event_type, 100);
    // tracked_at is ISO; offset-less values are read as Asia/Kolkata, the zone
    // every India Post office stamps. A take-off, loading or hand-over, and the rows the
    // airline reports with the hand-over, are read on its airport's clock, even
    // after a flight's arrival in the destination country; the destination's hand-over on the
    // clock of the airport the last flight landed at; a bag's unloading where its
    // route ends on that airport's; a scan abroad on the destination's.
    const zone = handedOver[index] ?? airportClockZone(providerCode, office, clean(rawEvent.tracked_at, 100), rawEvent.remarks) ?? reported[index]
      // A row among the destination post's keeps that reading.
      ?? (abroad.has(index) ? null : unloaded[index]!);
    const foreign = abroad.has(index) && !zone ? foreignClock(rawEvent.tracked_at, abroad.get(index) ?? null) : null;
    const read = foreign ? ('time' in foreign ? foreign.time : null) : zone
      ? mislabeledLocalTime(rawEvent.tracked_at, zone, 100)
      : isoTime(rawEvent.tracked_at, INDIA_ZONE, 100);
    // The airline's report of a bag's arrival labelled UTC past MySpeedPost's own sync of the reply is no UTC instant:
    // one came labelled hours after it, the wall clock of an airport ahead of UTC, as take-offs come. Its digits stay
    // its wall clock.
    const ahead = read && !zone && !foreign && syncedAt && UTC_LABEL.test(clean(rawEvent.tracked_at, 100))
      && (ARRIVAL_CODES.has(providerCode) || TRACK91_ARRIVALS.has(clean(rawEvent.event, 100)))
      && read.timestamp > syncedAt.timestamp + SYNC_LEEWAY_MS;
    const time = ahead ? null : read;
    const wall = ahead ? DateTime.fromMillis(read.timestamp, { zone: 'UTC' }).toISO({ includeOffset: false, suppressMilliseconds: true }) : null;
    const local = foreign && 'local' in foreign ? foreign : ahead && wall ? { local: wall, timestamp: read.timestamp } : null;
    const takeOff = providerCode === TAKE_OFF_CODE;
    const flight = flightDetails(providerCode, rawEvent.remarks, office);
    const wording = flight?.description ?? (takeOff ? 'Aircraft Departure' : indiaPostEventText(clean(rawEvent.event)));
    if (!(time || local) || !wording) return;
    const note = flight || takeOff ? '' : remarkNote(rawEvent);
    const description = note ? `${wording} (${note})` : wording;
    if (description === UNNAMED_EVENT) return;
    const pincode = /^\d{6}$/.test(clean(rawEvent.pincode, 6))
      ? clean(rawEvent.pincode, 6)
      : '';
    const airportCode = flight?.airport ?? (takeOff ? officeAirport(office) : undefined);
    // The destination's hand-over, and what the airline reports with it, name the Indian office of the first flight.
    const handOverZone = handedOver[index] ?? reported[index];
    const elsewhere = handOverZone != null && handOverZone !== INDIA_ZONE;
    const point = airportCode || elsewhere ? null : officePoint(rawEvent, office);
    const airport = airportCode ? AIRPORT_PLACES[airportCode] : undefined;
    const identity = JSON.stringify([time?.iso ?? local?.local, description, office, pincode, providerCode]);
    if (seen.has(identity)) return;
    seen.add(identity);
    const classified = classifyIndiaPostEvent(
      rawEvent.event_type,
      rawEvent.event,
      rawEvent.remarks,
    );
    parsed.push({
      event: {
        ...(time ? { time: time.iso } : { local_time: local!.local }),
        location: airport ? `${airport.name} (${airportCode}), ${airport.country}`
          : flight && !takeOff ? `${flight.airport} Airport` : elsewhere ? '' : officeLocation(office, pincode),
        description,
        stage: classified.stage,
        ...(classified.stage === 'exception' && indiaPostGoesBack(rawEvent.event_type, rawEvent.event, rawEvent.remarks)
          ? { return_state: 'under_way' as const } : {}),
        ...(providerCode ? { provider_code: SCAN_CODES.get(providerCode) ?? providerCode } : {}),
        ...(point ? { point } : {}),
      },
      taker: classified.stage === 'delivered' ? remarkTaker(note) : {},
      classified,
      timestamp: time?.timestamp ?? local!.timestamp,
      index,
    });
  });
  parsed.sort((left, right) => right.timestamp - left.timestamp || right.index - left.index);
  // After the destination office sends the item back, its ordinary rows, its round to the sender
  // included, are the return under way until the sender has it.
  const wayBack = indiaPostReturn(parsed.map(({ event }) => event));
  parsed.slice(0, wayBack + 1).forEach((item) => {
    item.event.provider_leg = 'return';
    const { stage } = item.classified;
    const back = returnLegStage(stage);
    if (back === stage) return;
    item.classified = { status: 'exception', stage: back };
    item.event.stage = back;
  });
  // The booking office can file its own bagging of the item after another office delivered it, with other items of the
  // same day in one second: the item stays delivered.
  const [newest, before] = parsed;
  const latest = newest?.event.location && BAGGED.test(newest.event.description ?? '') && newest.event.location === parsed.at(-1)!.event.location
    && before?.classified.stage === 'delivered' && before.event.location !== newest.event.location ? before : newest;
  if (!newest || !latest) throw new SchemaError('India Post', 'India Post returned no usable tracking events');
  if (latest !== newest) Object.assign(newest.event, { stage: 'delivered', stage_source: 'none' });
  const classified = latest.classified.status === 'unknown'
    ? { status: 'in_transit' as const, stage: 'in_transit' }
    : latest.classified;
  // Who took the item at a delivery before a new round or dispatch is not who has it now.
  const taker = parsed.slice(0, sinceLastRound(parsed.map(({ event }) => event)).length)
    .find((item) => item.taker.signed_by || item.taker.delivery_note)?.taker;
  return {
    status: classified.status,
    current_stage: classified.stage,
    last_status_text: latest.event.description,
    last_update: latest.event.time ?? null,
    ...(typeof latest.event.local_time === 'string' ? { last_update_local: latest.event.local_time } : {}),
    expected_delivery: null,
    timezone: INDIA_ZONE,
    ...(service ? { service_name: service } : {}),
    ...(classified.stage === 'delivered' ? taker : {}),
    // When MySpeedPost last asked India Post; an old value means stale history.
    ...(syncedAt ? { source_synced_at: syncedAt.iso } : {}),
    ...(place ? { receiver_address: place } : {}),
    // A S10 item goes on to that country's post, which the host may confirm with its own lookup.
    ...(destination?.code ? { destination_country: destination.code }
      : destination ? { destination_country_name: destination.name } : {}),
    ...(inputTruncated || parsed.length > 100 ? { history_truncated: true } : {}),
    events: parsed.slice(0, 100).map((item) => item.event),
  };
}

function enumValue(value: unknown): string {
  return Array.isArray(value) && typeof value[0] === 'string' ? value[0] : '';
}

/**
 * A component state other than Processing or Completed, without a rate limit
 * or Turnstile check to explain it. It says nothing about the shipment, so a
 * completed history the HTML still carries is used, and otherwise the lookup
 * is inconclusive.
 */
function otherState(status: string, html: string, trackingNumber: string): CarrierResult {
  try {
    return parseIndiaPostTrackingHtml(html, trackingNumber);
  } catch {
    const state = /^[A-Za-z_]{1,40}$/.test(status) ? status : 'unrecognised';
    throw new IndeterminateError('India Post', `India Post tracking is in the ${state} state`);
  }
}

function parseTrackSnapshot(snapshot: string, trackingNumber: string): TrackComponent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(snapshot);
  } catch (error) {
    throw new SchemaError('India Post', 'India Post returned invalid Livewire state', { cause: error });
  }
  if (!isRecord(parsed) || !isRecord(parsed.data) || !isRecord(parsed.memo)
    || parsed.memo.name !== 'track-consignment') {
    throw new SchemaError('India Post', 'India Post returned invalid Livewire state');
  }
  const returned = clean(parsed.data.consignment_number, 64)
    .toLocaleUpperCase('en-US')
    .replace(/[\s.-]/g, '');
  if (returned !== trackingNumber) throw new SchemaError('India Post', 'India Post returned a different shipment');
  const status = enumValue(parsed.data.status);
  if (!status) throw new SchemaError('India Post', 'India Post returned an invalid tracking status');
  return { snapshot, data: parsed.data, status };
}

function initialTrackComponent(html: string, trackingNumber: string): TrackComponent {
  const $ = load(html);
  for (const element of $('[wire\\:snapshot]').toArray()) {
    const snapshot = $(element).attr('wire:snapshot');
    if (!snapshot) continue;
    try {
      const parsed: unknown = JSON.parse(snapshot);
      if (isRecord(parsed) && isRecord(parsed.memo) && parsed.memo.name === 'track-consignment') {
        return parseTrackSnapshot(snapshot, trackingNumber);
      }
    } catch {
      // A page can contain several unrelated Livewire components.
    }
  }
  throw new SchemaError('India Post', 'India Post did not return its tracking component');
}

function csrfToken(html: string): string {
  const token = clean(load(html)('meta[name="csrf-token"]').attr('content'), 512);
  if (!/^[A-Za-z0-9_-]{20,512}$/.test(token)) {
    throw new SchemaError('India Post', 'India Post did not issue a tracking session token');
  }
  return token;
}

function parseLivewireUpdate(payload: unknown, trackingNumber: string): LivewireUpdate {
  if (!isRecord(payload) || !Array.isArray(payload.components) || payload.components.length !== 1
    || !isRecord(payload.components[0])) {
    throw new SchemaError('India Post', 'India Post returned an invalid Livewire response');
  }
  const rawComponent = payload.components[0];
  if (typeof rawComponent.snapshot !== 'string') {
    throw new SchemaError('India Post', 'India Post returned an invalid Livewire response');
  }
  return {
    component: parseTrackSnapshot(rawComponent.snapshot, trackingNumber),
    effects: isRecord(rawComponent.effects) ? rawComponent.effects : {},
  };
}

/** Names of the analytics events a reply logs, such as `tracking_rate_limited`. */
function loggedEvents(effects: JsonObject): Set<string> {
  if (!Array.isArray(effects.dispatches)) return new Set();
  return new Set(
    effects.dispatches
      .filter(isRecord)
      .filter((dispatch) => dispatch.name === 'log_event' && isRecord(dispatch.params))
      .map((dispatch) => clean((dispatch.params as JsonObject).name, 100))
      .filter(Boolean),
  );
}

const TURNSTILE_REQUIRED = 'India Post tracking asks for a Turnstile check';

/** Once it rate-limits a client, MySpeedPost puts a Turnstile widget on the form. */
function turnstileRequired(html: string): boolean {
  return load(html)('.cf-turnstile').length > 0;
}

function dispatchNames(effects: JsonObject): Set<string> {
  if (!Array.isArray(effects.dispatches)) return new Set();
  return new Set(
    effects.dispatches
      .filter(isRecord)
      .map((dispatch) => clean(dispatch.name, 100))
      .filter(Boolean),
  );
}

// Since 2026-09-24 Cloudflare also injects its passive detection loader
// (/cdn-cgi/challenge-platform/scripts/jsd/main.js) into ordinary answers, so
// only the interstitial's own markers count as a challenge.
function challengePage(status: number, html: string, headers: Headers): boolean {
  return [401, 403, 419, 429].includes(status)
    || headers.get('cf-mitigated') === 'challenge'
    || /Just a moment|Enable JavaScript and cookies|cf-chl-|_cf_chl_opt/i.test(html);
}

/** The poll interval, cut short as soon as the lookup's signal aborts. */
async function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (milliseconds <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export class IndiaPostTracker {
  readonly timeoutMs: number;
  readonly pollIntervalMs: number;
  readonly maxPollAttempts: number;
  readonly workerPollIntervalMs: number;
  readonly fetcher: typeof fetch;
  readonly now: () => Date;

  constructor(options: IndiaPostTrackerOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.maxPollAttempts = options.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;
    this.workerPollIntervalMs = options.workerPollIntervalMs ?? DEFAULT_WORKER_POLL_INTERVAL_MS;
    this.fetcher = options.fetcher ?? fetch;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new TypeError('India Post timeout must be positive');
    }
    if (!Number.isFinite(this.pollIntervalMs) || this.pollIntervalMs < 0
      || !Number.isFinite(this.workerPollIntervalMs) || this.workerPollIntervalMs < 0) {
      throw new TypeError('India Post poll interval cannot be negative');
    }
    if (!Number.isInteger(this.maxPollAttempts) || this.maxPollAttempts < 1) {
      throw new TypeError('India Post poll attempts must be positive');
    }
  }

  private async request(
    fetcher: typeof fetch,
    budget: LookupBudget,
    url: string,
    init: RequestInit,
  ): Promise<{ bytes: Uint8Array; html: string }> {
    const result = await fetchBounded(url, { ...init, signal: budget.signal }, {
      provider: 'India Post tracking',
      timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
      maxBytes: MAX_RESPONSE_BYTES,
      redirect: 'manual',
      fetcher,
      allowHttpError: true,
    });
    const html = decodeText(result.bytes);
    if (challengePage(result.response.status, html, result.response.headers)) {
      throw new IndiaPostChallengeError();
    }
    if (!result.response.ok) {
      throw new UpstreamHttpError('India Post tracking', result.response.status);
    }
    return { bytes: result.bytes, html };
  }

  private async update(
    fetcher: typeof fetch,
    budget: LookupBudget,
    trackingNumber: string,
    pageUrl: string,
    token: string,
    snapshot: string,
    calls: JsonObject[],
    updates: JsonObject = {},
  ): Promise<LivewireUpdate> {
    const result = await this.request(fetcher, budget, LIVEWIRE_UPDATE, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'en-US,en;q=0.9',
        'Content-Type': 'application/json',
        Origin: 'https://myspeedpost.com',
        Referer: pageUrl,
        'User-Agent': USER_AGENT,
        'X-Livewire': '',
      },
      body: JSON.stringify({
        _token: token,
        components: [{ snapshot, updates, calls }],
      }),
    });
    return parseLivewireUpdate(
      parseJsonBytes(result.bytes, 'India Post tracking'),
      trackingNumber,
    );
  }

  async fetch(trackingNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const normalized = normalizeIndiaPostTrackingNumber(trackingNumber);
    const pageUrl = indiaPostTrackingUrl(normalized);
    // The default budget covers the page, the first update, then every poll
    // after its pause.
    const budget = lookupBudget(
      context,
      (this.maxPollAttempts + 2) * this.timeoutMs + this.maxPollAttempts * this.pollIntervalMs,
    );
    // The Livewire flow is stateful: the session cookie issued with the page
    // must travel with every /livewire/update call, so the jar is per lookup.
    const fetcher = makeFetchCookie(this.fetcher, new CookieJar());
    const page = await this.request(fetcher, budget, pageUrl, {
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent': USER_AGENT,
      },
    });
    const initial = initialTrackComponent(page.html, normalized);
    if (initial.status === 'Completed') {
      const cached = parseIndiaPostTrackingHtml(page.html, normalized);
      const syncedAt = typeof cached.source_synced_at === 'string' ? Date.parse(cached.source_synced_at) : NaN;
      if (Number.isFinite(syncedAt) && this.now().getTime() - syncedAt < REFRESH_AFTER_MS) return cached;
      // Without a Turnstile token, Refresh would only reset the widget.
      if (turnstileRequired(page.html)) return cached;
      // What the page's Refresh button sends. A failed refresh still leaves
      // the cached history, which is better than no answer.
      try {
        return await this.complete(fetcher, budget, normalized, pageUrl, csrfToken(page.html), initial.snapshot, [{
          path: '',
          method: '__dispatch',
          params: ['refresh_consignment', { userTimezone: USER_TIMEZONE }],
        }], { userTimezone: USER_TIMEZONE });
      } catch {
        // A caller that cancelled is not waiting for an answer; one whose
        // deadline passed still takes the history already in hand.
        const reason: unknown = context.signal?.reason;
        if (context.signal?.aborted && !(reason instanceof DOMException && reason.name === 'TimeoutError')) throw reason;
        return cached;
      }
    }
    if (!['New', 'Processing'].includes(initial.status)) return otherState(initial.status, page.html, normalized);
    // Submitting without a token only resets the widget.
    if (initial.status === 'New' && turnstileRequired(page.html)) throw new IndiaPostChallengeError(TURNSTILE_REQUIRED);

    const token = csrfToken(page.html);
    return initial.status === 'Processing'
      ? this.complete(fetcher, budget, normalized, pageUrl, token, initial.snapshot, [{
        path: '',
        method: 'fetchStatus',
        params: [],
      }])
      : this.complete(fetcher, budget, normalized, pageUrl, token, initial.snapshot, [{
        path: '',
        method: '__dispatch',
        params: ['set_consignment_number', { consignment_number: normalized }],
      }, {
        path: '',
        method: 'submit',
        params: [USER_TIMEZONE],
      }], { userTimezone: USER_TIMEZONE });
  }

  /** Send the first calls, then poll `fetchStatus` until the component completes. */
  private async complete(
    fetcher: typeof fetch,
    budget: LookupBudget,
    normalized: string,
    pageUrl: string,
    token: string,
    snapshot: string,
    calls: JsonObject[],
    updates: JsonObject = {},
  ): Promise<CarrierResult> {
    let update = await this.update(fetcher, budget, normalized, pageUrl, token, snapshot, calls, updates);
    for (let attempt = 0; attempt <= this.maxPollAttempts; attempt += 1) {
      const names = dispatchNames(update.effects);
      if (names.has('consignment_not_found')) throw new NotFoundError('India Post');
      if (loggedEvents(update.effects).has('tracking_rate_limited')) throw new RateLimitedError('India Post');
      if (names.has('turnstile-reset')) throw new IndiaPostChallengeError(TURNSTILE_REQUIRED);
      if (handedToTrack91(update.effects, normalized)) return this.track91(fetcher, budget, normalized);
      const html = typeof update.effects.html === 'string' ? update.effects.html : '';
      if (update.component.status === 'Completed') {
        if (!html) throw new SchemaError('India Post', 'India Post returned an empty completed response');
        return parseIndiaPostTrackingHtml(html, normalized);
      }
      if (update.component.status !== 'Processing') return otherState(update.component.status, html, normalized);
      if (attempt === this.maxPollAttempts) break;
      await pause(this.pollIntervalMs, budget.signal);
      update = await this.update(
        fetcher,
        budget,
        normalized,
        pageUrl,
        token,
        update.component.snapshot,
        [{ path: '', method: 'fetchStatus', params: [] }],
      );
    }
    // The backend kept saying "Processing": it answered, but it proved nothing
    // about the shipment, so this must not become a not-found cooldown.
    throw new IndeterminateError('India Post', 'India Post tracking did not complete in time');
  }

  /** track91's page for the number, where MySpeedPost hands the lookup: submit, then poll its worker. */
  private async track91(fetcher: typeof fetch, budget: LookupBudget, normalized: string): Promise<CarrierResult> {
    const pageUrl = `${TRACK91_PAGE}?n=${encodeURIComponent(normalized)}`;
    const page = await this.request(fetcher, budget, pageUrl, {
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent': USER_AGENT,
      },
    });
    const $ = load(page.html);
    const updateUrl = clean($('[data-update-uri]').first().attr('data-update-uri'), 200);
    const snapshot = $('[wire\\:snapshot]').toArray().map((element) => $(element).attr('wire:snapshot'))
      .find((value) => value?.includes('"tracking.tracker"'));
    if (!TRACK91_UPDATE.test(updateUrl) || !snapshot) throw new SchemaError('India Post', 'India Post did not return its tracking component');
    const token = csrfToken(page.html);
    let component = track91Component(snapshot, normalized);
    let calls: JsonObject[] = [{ path: '', method: 'submitTrackRequest', params: [INDIA_ZONE] }];
    let updates: JsonObject = { userTimezone: INDIA_ZONE };
    for (let attempt = 0; attempt <= this.maxPollAttempts; attempt += 1) {
      if (attempt > 0) await pause(this.workerPollIntervalMs, budget.signal);
      const reply = await this.request(fetcher, budget, updateUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Accept-Language': 'en-US,en;q=0.9',
          'Content-Type': 'application/json',
          Origin: TRACK91_ORIGIN,
          Referer: pageUrl,
          'User-Agent': USER_AGENT,
          'X-Livewire': '',
        },
        body: JSON.stringify({ _token: token, components: [{ snapshot: component.snapshot, updates, calls }] }),
      });
      const payload = parseJsonBytes(reply.bytes, 'India Post tracking');
      const first: unknown = isRecord(payload) && Array.isArray(payload.components) ? payload.components[0] : undefined;
      if (!isRecord(first)) throw new SchemaError('India Post', 'India Post returned invalid Livewire state');
      if (isRecord(first.effects) && dispatchNames(first.effects).has('turnstile-reset')) throw new IndiaPostChallengeError(TURNSTILE_REQUIRED);
      component = track91Component(first.snapshot, normalized);
      const result = dehydrated(component.data.result);
      if (isRecord(result)) return parseIndiaPostTrack91Result(result, normalized);
      // An error says nothing proven about the shipment; nor does a worker that stopped without a result.
      if (component.data.errorCode != null || component.data.errorMessage != null || component.data.workerPolling !== true) {
        throw new IndeterminateError('India Post', 'India Post tracking ended without a history');
      }
      calls = [{ path: '', method: 'pollWorkerStatus', params: [] }];
      updates = {};
    }
    throw new IndeterminateError('India Post', 'India Post tracking did not complete in time');
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new IndiaPostTracker({ fetcher: environment.fetcher });
  return {
    id: 'india-post',
    // The Livewire submit-and-poll cycle is part of the direct call: it is one
    // stateful conversation with one host, not a fallback tier.
    steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
