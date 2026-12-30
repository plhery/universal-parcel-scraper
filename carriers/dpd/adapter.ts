import { setTimeout as delay } from 'node:timers/promises';

import { randomBytes } from 'node:crypto';
import { contains, load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { lookupBudget, type AdapterFactory, type LookupBudget, type TrackingContext } from '../../core/adapter/index.js';
import { DELIVERY_POSTCODE, deliveryPostcodeText } from '../../core/catalog/postcode.js';
import { dpdParcelNumber, dpdShipmentParcel } from '../../core/detection/dpd.js';
import { BudgetExceededError, carrierErrorKind, ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError, type CarrierErrorKind, type CarrierErrorOptions } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { runSteps } from '../../core/runner/index.js';
import { classifyWording, type Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay, countryCode, isoTime, explicitOffsetTime, zonedTime, type ParsedTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf, type TrawlClient } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { DPD_DE_SESSION_OPENING, DpdOtherCountryError, sharedDpdAppService, type DpdParcelShop } from '../dpd-de/service.js';
import {
  API_LABELS, NOTICE_SCANS, PROOF_OF_DELIVERY_SCAN, apiStage, apiStatus, isBackAtDepot, isInstructedScan, startsReturn, wordedScanStage, wordingStatus,
} from './status.js';

// Protocol provenance:
// - The myDPD Android application talks to a guest JSON API: a Firebase
//   installation identifies the app, Remote Config hands out the guest Basic
//   credential, that credential buys a client-credentials access token, and the
//   token reads `/v10/parcels/details/<number>`. Every value below is shipped
//   publicly in the application; none of it is an account secret.
// - The delivery postcode is optional. With it, DPD unlocks verified scans and
//   the delivery window; without it the lookup continues with
//   `continueWithoutVerification=true`. A rejected postcode (HTTP 400) is
//   retried once without verification and reported as unverified rather than
//   failing the lookup. DPD answers a postcode of another country's shape the
//   same way as a wrong one, and types the refusal `PROVIDE_ZIP_CODE`.
// - DPD answers a number it has no parcel for with a details 404, or a 400
//   typed `PARCEL_NOT_FOUND`. The 400 settles it only without a postcode: a
//   real parcel looked up that way returns its history.
// - The consignee web page is the fallback when the guest API is inconclusive,
//   except HTTP 503: the service is down, irrespective of the parcel number.
//   It sits behind Cloudflare, so it is fetched through the browser service's
//   legacy command API when one is configured and directly otherwise.
const TRACKING_BASE = 'https://www.dpdgroup.com/ch/mydpd/my-parcels/incoming';
const FETCH_BASE = 'https://www.dpdgroup.com/ch/mydpd/my-parcels/track';
const API_BASE = 'https://www.dpdgroup.com/concept/webservice';
const OAUTH_URL = `${API_BASE}/oauth/token?grant_type=client_credentials`;
const DETAILS_BASE = `${API_BASE}/v10/parcels/details`;
const FIREBASE_PROJECT = 'consignee-portal';
const FIREBASE_PROJECT_NUMBER = '959401347543';
const FIREBASE_APP_ID = '1:959401347543:android:8d1a84133332291109e392';
// Public, app-restricted identifier shipped in the myDPD Android application.
const FIREBASE_API_KEY = 'AIzaSyDHMkUNUyUwFrQzKJhdC_J-L7QEwNUzwrc'; // gitleaks:allow
const ANDROID_PACKAGE = 'com.dpdgroup.chatbot.lemny.prod';
const ANDROID_CERT = '3872ACD98DE975F69C68CAF5119A5A1B2024B873';
const CLIENT_VERSION = '3.79.14';
const INSTALLATIONS_URL = `https://firebaseinstallations.googleapis.com/v1/projects/${FIREBASE_PROJECT}/installations`;
const REMOTE_CONFIG_URL = `https://firebaseremoteconfig.googleapis.com/v1/projects/${FIREBASE_PROJECT_NUMBER}/namespaces/firebase:fetch`;
const TIMEZONE = 'Europe/Zurich';
const JADLOG_SEARCH_URL = 'https://www.jadlog.com.br/jadlog/home';

/** A guest business unit: `businessUnit=DPD-<country>`, unless the unit has a selector of its own. */
export type DPDCountry = 'CH' | 'DE' | 'BE' | 'NL' | 'HU' | 'IT' | 'BR' | 'AR';

/**
 * What the unit changes beyond its selector: the carrier a lookup is filed
 * under, the network recognition names, and the zone a reply's clock is read
 * in when DPD names none. German replies keep the Swiss reading they have
 * always had: both countries share the same civil-clock rules.
 */
/**
 * `sender`, for a unit whose recognition reads where a parcel was sent from, is the business
 * unit DPD names as the shipment's. DPD Belux's GeoData guide sets `034` before every Belgian
 * customer's depot, where GeoRouting puts the business unit. `selector` replaces `DPD-<country>`.
 * `unclaimed` marks the group's own entry, whose recognition knows only a parcel no unit claims.
 */
interface DPDUnit {
  carrier: string; name: string; adjective: string; zone: string; sender?: string; selector?: string; unclaimed?: true;
}
const UNITS: Readonly<Record<DPDCountry, DPDUnit>> = {
  CH: { carrier: 'dpd', name: 'DPD Switzerland', adjective: 'Swiss', zone: TIMEZONE },
  DE: { carrier: 'dpd-de', name: 'DPD Germany', adjective: 'German', zone: TIMEZONE },
  // The selector the other units' group lookups use, and one that reads a parcel wherever DPD places it.
  BE: { carrier: 'dpd-be', name: 'DPD Belgium', adjective: 'Belgian', zone: 'Europe/Brussels', sender: '034' },
  NL: { carrier: 'dpd-nl', name: 'DPD Netherlands', adjective: 'Dutch', zone: 'Europe/Amsterdam' },
  HU: { carrier: 'dpd-hu', name: 'DPD Hungary', adjective: 'Hungarian', zone: 'Europe/Budapest' },
  // The group's network in Italy is BRT's, whose BRTcodes the guest service reads.
  IT: { carrier: 'brt', name: 'BRT', adjective: 'Italian', zone: 'Europe/Rome' },
  // The group's network in Brazil is Jadlog's, which the myJadlog app reads under this selector.
  BR: { carrier: 'jadlog', name: 'Jadlog', adjective: 'Brazilian', zone: 'America/Sao_Paulo', selector: 'JADLOG' },
  // The guest service reads DPD Argentina's unit apart: it does not find European parcels under it.
  AR: { carrier: 'dpd-ar', name: 'DPD Argentina', adjective: 'Argentine', zone: 'America/Argentina/Buenos_Aires' },
};
/**
 * The group's own name for a parcel the guest service holds that no unit claims, read under
 * Belgium's selector, which reads a parcel wherever DPD places it. A clock DPD names no zone for
 * is read in Belgian time, as under that selector.
 */
const GROUP: DPDUnit = { carrier: 'dpd-group', name: 'DPD', adjective: 'DPD', zone: 'Europe/Brussels', unclaimed: true };
/** Units read through the guest API alone, with no page or app tier after it. */
const GUEST_ONLY: ReadonlySet<DPDCountry> = new Set(['BE', 'NL', 'HU', 'IT', 'BR', 'AR']);
/** The business unit code Geopost's replies give Jadlog's parcels. */
const JADLOG_UNIT = '060';
/** Guest statuses at the delivery depot or after it. Before it, the status's country can be the sender's. */
const DELIVERY_SIDE: ReadonlySet<string> = new Set([
  'AT_DELIVERY_CENTER', 'PARCEL_OUT_FOR_DELIVERY', 'AVAILABLE_FOR_COLLECTION', 'UNSUCCESSFUL_DELIVERY_ATTEMPT', 'DELIVERED',
]);
/**
 * DPD's units that read a parcel in their country with its own scans and places, by the country
 * code DPD gives: Switzerland's, Germany's and the units DPD Germany's abroad step asks.
 */
export const DPD_DELIVERY_UNITS: Readonly<Record<string, string>> = {
  CH: 'dpd', DE: 'dpd-de', AT: 'dpd-at', GB: 'dpd-uk', IE: 'dpd-ie', PL: 'dpd-pl', PT: 'dpd-pt', FR: 'dpd-fr', ES: 'seur', IT: 'brt',
};
/**
 * Countries where a DPD unit, or the group's network there, answers recognition for a parcel DPD
 * places in it: the guest units', the delivery units', South Africa's and China's. Belgium's is
 * left out: its unit claims only what it sent, so a parcel from abroad DPD places there is the group's.
 */
const ANSWERING_COUNTRIES: ReadonlySet<string> = new Set([...Object.keys(UNITS), ...Object.keys(DPD_DELIVERY_UNITS), 'ZA', 'CN']
  .filter((country) => country !== 'BE'));
/** Business units whose network claims a parcel they sent wherever DPD places it: DPD Belux's and DPD France's. */
const CLAIMING_SENDERS: ReadonlySet<string> = new Set(['034', '038']);
const DEFAULT_TIMEOUT_MS = 90_000;
/** How long a failed guest login answers new lookups before the next attempt. */
const TOKEN_FAILURE_MEMORY_MS = 30_000;
/** The browser service may spend the whole request timeout plus its own transport allowance. */
const SOLVER_ALLOWANCE_MS = 15_000;
const MAX_BYTES = 10_000_000;
/** Left to a lookup that waited for its pickup shop's address, to answer without it. */
const SHOP_RESERVE_MS = 5_000;

/** Cloudflare interrupted the consignee page with an interactive challenge. */
export class DPDChallengeError extends ChallengeError {
  constructor(message = 'DPD returned a Cloudflare browser challenge', options?: CarrierErrorOptions) {
    super('DPD', message, options);
    this.name = 'DPDChallengeError';
  }
}

/**
 * The guest API answered, but the answer proves nothing about the shipment
 * (unreachable, malformed, unauthenticated, or an HTTP status the guest flow
 * handles itself, except HTTP 503). The rendered page is allowed to recover from it.
 */
export class DPDAPIError extends IndeterminateError {
  constructor(message: string, options?: CarrierErrorOptions) {
    super('DPD guest API', message, options);
    this.name = 'DPDAPIError';
  }
}

/** DPD positively reports that it does not know the parcel number. */
export class DPDTrackingError extends NotFoundError {
  constructor(options?: CarrierErrorOptions) {
    super('DPD', 'DPD could not locate the shipment', options);
    this.name = 'DPDTrackingError';
  }
}

class DPDAPIHttpError extends DPDAPIError {
  /** Always present for HTTP errors; narrowed from the optional base field. */
  declare readonly status: number;
  /** The `exceptionType` the guest API names in a refusal's JSON body, or ''. */
  readonly exceptionType: string;
  /** The wait a `Retry-After` header asked for, kept apart from the inconclusive error's own. */
  readonly retryAfterHeaderMs: number | undefined;

  constructor(status: number, exceptionType = '', retryAfterHeaderMs?: number) {
    super(`DPD guest API returned HTTP ${status}`, { status });
    this.name = 'DPDAPIHttpError';
    this.exceptionType = exceptionType;
    this.retryAfterHeaderMs = retryAfterHeaderMs;
  }
}

/** Guest replies that were Cloudflare's challenge or block page rather than DPD's own. */
const CHALLENGED = new WeakSet<object>();

// Cloudflare's interactive challenge, and the page its firewall serves a network it blocks:
// US datacenter addresses, GitHub's runners among them, get the block page from the guest API.
function challengePage(response: Response, bytes: Uint8Array): boolean {
  return response.headers.get('cf-mitigated') === 'challenge'
    || /Just a moment|Enable JavaScript and cookies|Attention Required! \| Cloudflare|Sorry, you have been blocked/i
      .test(decodeText(bytes.subarray(0, 20_000)));
}

/** A `Retry-After` header, in seconds or as a date, in milliseconds. */
function retryAfterMs(value: string | null): number | undefined {
  const text = value?.trim() ?? '';
  if (/^\d{1,6}$/.test(text)) return Number(text) * 1_000;
  const at = /[a-z]/i.test(text) ? Date.parse(text) : Number.NaN;
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

/** The refusal's `exceptionType` (`PARCEL_NOT_FOUND`, `PROVIDE_ZIP_CODE`…), or '' for any other body. */
function exceptionType(bytes: Uint8Array): string {
  let body: unknown;
  try {
    body = parseJsonBytes(bytes, 'DPD guest API');
  } catch {
    return '';
  }
  const type = isRecord(body) ? body.exceptionType : undefined;
  return typeof type === 'string' && /^[A-Z][A-Z_]{0,63}$/.test(type) ? type : '';
}

/**
 * The rendered page recovers exactly what the guest API path used to hand it:
 * an inconclusive answer, a transport failure, or a payload that did not match
 * the request. A positive "unknown parcel" ends the lookup instead.
 */
const PAGE_RECOVERS = new Set<CarrierErrorKind>(['indeterminate', 'transport', 'schema']);

/**
 * Local to this adapter: the guest API mixes strings and numbers in the fields
 * we project, and its labels are not length-capped here (they are capped at the
 * projection site instead), so `core/transport`'s string-only `clean` would
 * change what a numeric city or code normalizes to. Anything else (objects,
 * arrays, booleans) is empty: `String()` of an object is "[object Object]".
 */
function clean(value: unknown): string {
  const text = textual(value);
  return text === undefined ? '' : String(text).trim().split(/\s+/).filter(Boolean).join(' ');
}

/**
 * The value when `clean` can read it, otherwise undefined, so a `??` chain
 * passes over an object as it does over null. An empty string still stops the
 * chain: stored events are keyed on what that chain produced.
 */
function textual(value: unknown): string | number | undefined {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
    ? value
    : undefined;
}

/** What DPD writes where it has no value, e.g. `country: "UNDEFINED"` on customs scans. */
const PLACEHOLDERS = new Set(['UNDEFINED', 'UNKNOWN', 'NULL', 'NONE', 'N/A', '-']);

/** Provider text with DPD's placeholders read as empty. */
function known(value: unknown): string {
  const text = clean(value);
  return PLACEHOLDERS.has(text.toUpperCase()) ? '' : text;
}

/** The first candidate that carries real text. */
function firstText(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    const text = known(candidate);
    if (text) return text;
  }
  return '';
}

function optionalText(value: unknown): string | null {
  return clean(value) || null;
}

/** A guest API code (`DEY`, `PARCEL_HANDED`) fit to travel as `provider_code`, or ''. */
function scanCode(value: unknown): string {
  const code = known(value).toUpperCase().replaceAll(' ', '_');
  return /^[A-Z0-9_]{1,40}$/.test(code) ? code : '';
}

export function dpdTrackingUrl(trackingNumber: string, language?: string): string {
  const url = new URL(TRACKING_BASE);
  url.searchParams.set('parcelNumber', trackingNumber);
  if (language) url.searchParams.set('lang', language);
  return url.toString();
}

/** Page timestamps are Swiss wall-clock without an offset; unparsable values stay raw. */
function eventTime(date: string, clock: string): string {
  const value = `${date} ${clock}`.trim();
  const formats = clock
    ? ['dd.MM.yyyy HH:mm:ss', 'dd.MM.yyyy HH:mm', 'dd.MM.yyyy']
    : ['dd.MM.yyyy'];
  for (const format of formats) {
    const parsed = zonedTime(value, format, TIMEZONE);
    if (parsed) return parsed.iso;
  }
  return value;
}

/** A page row's day, `dd.MM.yyyy`, when it shows no time: a date alone, never midnight. */
function pageDay(date: string): string | null {
  const day = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(paddedDate(date));
  return day ? calendarDay(Number(day[3]), Number(day[2]), Number(day[1])) : null;
}

function apiDescription(value: unknown): string {
  const key = clean(value).toUpperCase().replaceAll(' ', '_');
  return API_LABELS[key] ?? key.toLocaleLowerCase('en-US')
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function apiSender(payload: JsonObject, current: JsonObject): string | null {
  // Webshop sender only, never the recipient. A verified lookup sends
  // `sender` as an object with a company, a name, an id and a postal address:
  // only the company, then the name, is read.
  const sender = isRecord(payload.sender) ? payload.sender : {};
  const value = firstText(
    sender.companyName, sender.name, payload.senderName, payload.sender, current.senderName,
  );
  return value ? value.slice(0, 200) : null;
}

/**
 * The recipient of a verified lookup: the name with the company, and the address with its street
 * first, what completes it (`additionalAddress`, the building) and the postcode and town. DPD's
 * delivery postcode (`gttsZipCode`) stands in for an address without one. The address's country is
 * the parcel's destination, which a guest's reply tells by the depot that delivers.
 */
function apiRecipient(payload: JsonObject): Pick<CarrierResult, 'receiver_name' | 'receiver_address' | 'destination_country'> {
  const receiver = isRecord(payload.receiver) ? payload.receiver : {};
  const address = isRecord(receiver.address) ? receiver.address : {};
  const joined = (values: unknown[], separator: string) => [...new Set(values.map(known))].filter(Boolean).join(separator);
  const name = joined([receiver.name, receiver.companyName], ', ') || known(payload.receiverName);
  const place = joined([
    joined([address.streetName, address.houseNumber], ' '), address.additionalAddress, address.additionalInformation, address.building,
    joined([firstText(address.zipCode, payload.gttsZipCode), address.city], ' '),
  ], '\n') || known(payload.receiverAddress);
  const country = countryCode(known(address.country));
  return { ...(name ? { receiver_name: name.slice(0, 200) } : {}), ...(place ? { receiver_address: place.slice(0, 300) } : {}),
    ...(country ? { destination_country: country } : {}) };
}

function apiPickupPoint(payload: JsonObject, current: JsonObject, stage: string | null): string | null {
  if (stage !== 'ready_for_pickup') return null;
  // The receiver's name is not a collection point's: it names the recipient.
  const value = firstText(
    ...[current.pickupPoint, current.parcelShop, payload.pickupPoint, payload.parcelShop]
      .map((candidate) => (isRecord(candidate) ? firstText(candidate.name, candidate.shopName) : candidate)),
  );
  return value ? value.slice(0, 200) : null;
}

/** The proof of delivery, after a doorstep delivery (DEYY) or a collection from a pickup point (DODEYY). */
const PROOF_OF_DELIVERY_SCANS = new Set([PROOF_OF_DELIVERY_SCAN, 'DODEYY']);

/** Scans at DPD's depots and hubs. */
const DEPOT_SCANS = new Set(['ORI', 'SPL', 'HUI', 'HUS', 'DLI', 'DLS', 'DLQ', 'DLO']);

/**
 * The PUDO id of the shop the parcel waits at: that of the newest scan naming
 * one, unless a depot scan came after it, as after the sender's drop-off at a
 * shop. Verified replies only: `parcelHistory` names no shop.
 */
function pickupShopId(payload: JsonObject): string {
  const scans = (Array.isArray(payload.parcelEvents) ? payload.parcelEvents.filter(isRecord) : [])
    .map((raw, index) => ({ raw, index, wallClock: `${clean(raw.date)}T${clean(raw.time)}` }))
    .sort((left, right) => right.wallClock.localeCompare(left.wallClock) || left.index - right.index);
  for (const { raw } of scans) {
    const id = clean(raw.pudoId);
    if (/^[A-Z]{2}\d{1,12}$/.test(id)) return id;
    if (DEPOT_SCANS.has(scanCode(raw.eventType))) return '';
  }
  return '';
}

function apiLocation(event: JsonObject): string {
  const city = known(event.city);
  // A scan's own `country` wins even when it is a placeholder: `depotCountry`
  // names the business unit's depot on every scan, customs and paperwork scans
  // included. It stays the last fallback for a scan that names no country at
  // all, as it always was, so places stored from such scans keep their identity.
  const country = known(textual(event.country) ?? textual(event.countryCode) ?? textual(event.depotCountry));
  return city && country && city.toLocaleLowerCase('en-US') !== country.toLocaleLowerCase('en-US')
    ? `${city}, ${country}`
    : city || country;
}

/**
 * A scan's `eventDateAndTimeZoneId` as a zone luxon reads. DPD sends "+02:00"
 * and "Europe/Zurich"; "+0200", "UTC+2", "Z", "UTC" and "GMT" are accepted
 * too. Anything else passes through, and an unreadable zone means the unit's.
 */
function scanZone(value: unknown): string {
  const text = clean(value);
  if (/^(?:Z|UTC|GMT)$/i.test(text)) return 'UTC';
  const offset = /^(?:UTC|GMT)?([+-])(\d{1,2}):?(\d{2})?$/i.exec(text);
  if (!offset) return text;
  const [, sign, hours, minutes = '00'] = offset;
  return Number(hours) <= 14 && Number(minutes) < 60 ? `UTC${sign}${hours!.padStart(2, '0')}:${minutes}` : '';
}

/** How this adapter read a zone id before `scanZone`; stored events carry its spelling. */
function storedTime(value: string, zoneId: unknown, unitZone: string): ParsedTime | null {
  const zoneText = clean(zoneId);
  const zone = /^[+-]\d{2}:\d{2}$/.test(zoneText) ? `UTC${zoneText}` : zoneText || unitZone;
  return isoTime(value, zone) ?? (zoneText ? isoTime(value, unitZone) : null);
}

/**
 * Guest API timestamps: an explicit offset wins, then the zone DPD names for
 * that scan, then the unit's zone (Swiss time but for Belgium, the
 * Netherlands, Hungary, Italy, Brazil and Argentina). Unparsable values keep their raw text.
 *
 * The sync keys stored events on this exact string. When the instant is the
 * one the adapter read before (with `storedZoneId`, the unit's zone for
 * `parcelEvents`), the earlier spelling is returned so no stored scan is
 * duplicated.
 */
function apiEventTime(
  unitZone: string,
  date: unknown,
  clock: unknown = '',
  zoneId: unknown = null,
  storedZoneId: unknown = zoneId,
): string {
  const dateText = clean(date);
  const clockText = clean(clock);
  const value = clockText ? `${dateText}T${clockText}` : dateText;
  if (!value) return '';
  const offsetParsed = explicitOffsetTime(value);
  if (offsetParsed) return offsetParsed.iso;
  const zone = scanZone(zoneId);
  const parsed = (zone ? isoTime(value, zone) : null) ?? isoTime(value, unitZone);
  const stored = storedTime(value, storedZoneId, unitZone);
  return (stored && stored.timestamp === parsed?.timestamp ? stored : parsed)?.iso
    ?? clean(`${dateText} ${clockText}`);
}

/** The parcel weight in kilograms; absent, zero and implausible values are dropped. */
function apiWeight(value: unknown): number | null {
  const text = clean(value).replace(',', '.');
  const weight = /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : Number.NaN;
  return Number.isFinite(weight) && weight > 0 && weight < 10_000 ? weight : null;
}

function expectedDelivery(payload: JsonObject): string | null {
  const rawDate = clean(payload.deliveryDate);
  if (!rawDate) return null;
  const date = /^\d{4}-\d{2}-\d{2}/.exec(rawDate)?.[0] ?? rawDate;
  const shortTime = (value: unknown) => /^(\d{2}:\d{2})/.exec(clean(value))?.[1] ?? '';
  const from = shortTime(payload.deliveryTimeFrom);
  const to = shortTime(payload.deliveryTimeTo);
  if (from && to) return `${date} ${from}–${to}`;
  return from || to ? `${date} ${from || to}` : date;
}

/** Scans in which DPD states a delivery day: an estimate, a changed date or the email notice. */
const DELIVERY_NOTICE = /\b(?:estimated to be|will be) delivered on\b/i;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
  'october', 'november', 'december'];

/** A notice clock as 24-hour `HH:mm`; it stays the recipient's wall clock. */
function noticeClock(text: string | undefined): string | null {
  const match = /^(\d{1,2}):([0-5]\d)(?:\s*([AP])M)?$/i.exec(text ?? '');
  if (!match) return null;
  const hour = Number(match[1]);
  const half = match[3]?.toUpperCase();
  if (half ? hour < 1 || hour > 12 : hour > 23) return null;
  return `${String(half ? (hour % 12) + (half === 'P' ? 12 : 0) : hour).padStart(2, '0')}:${match[2]}`;
}

/** "…delivered on: Thursday, July 16, 2026", optionally followed by "between 9:00 AM and 12:00 PM". */
function noticeEstimate(text: string): string | null {
  const match = /\bdelivered on:?\s+(?:[a-z]+,\s*)?([a-z]+)\s+(\d{1,2}),\s*(\d{4})(?:\s+between\s+(\d{1,2}:\d{2}(?:\s*[AP]M)?)\s+and\s+(\d{1,2}:\d{2}(?:\s*[AP]M)?))?/i.exec(text);
  const month = match ? MONTHS.indexOf(match[1]!.toLowerCase()) + 1 : 0;
  const day = match && month ? calendarDay(Number(match[3]), month, Number(match[2])) : null;
  if (!match || !day) return null;
  const from = noticeClock(match[4]);
  const to = noticeClock(match[5]);
  return from && to && from <= to ? `${day} ${from}–${to}` : day;
}

/** DPD's email for the round of the day it is sent on: "…will be delivered between 9:37 AM and 11:37 AM", without a day. */
const ROUND_NOTICE = /\bwill be delivered between (\d{1,2}:\d{2}(?:\s*[AP]M)?) and (\d{1,2}:\d{2}(?:\s*[AP]M)?)/i;

/** The window that email names, on its own day, unless its end had passed when it was sent. */
function roundWindow(event: CarrierEvent): string | null {
  const match = ROUND_NOTICE.exec(event.description ?? '');
  const sent = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(event.time ?? '');
  const [from, to] = [noticeClock(match?.[1]), noticeClock(match?.[2])];
  return sent && from && to && from <= to && sent[2]! < to ? `${sent[1]} ${from}–${to}` : null;
}

/**
 * Newest scan first. The guest API has listed a parcel's scans oldest first,
 * and the summary and freshness watermark read the first event. Equal or
 * unreadable times keep the payload's order, read newest first.
 */
function newestFirst(events: CarrierEvent[]): CarrierEvent[] {
  if (listsNewestFirst(events) === false) events.reverse();
  return events
    .map((event) => ({ event, timestamp: Date.parse(event.time ?? '') || 0 }))
    .sort((left, right) => right.timestamp - left.timestamp)
    .map(({ event }) => event);
}

/**
 * The parcel a guest reply files a sender's own code under: DPD found it by that code
 * (`BY_SHIPMENT_ID`), names the code as the parcel's original one and places the parcel in
 * `country`. A reply naming another original code, as one for another parcel of the shipment
 * can, binds nothing.
 */
export function dpdOriginalCodeParcel(payload: unknown, code: string, country: string): string | null {
  if (!isRecord(payload)) return null;
  const parcel = clean(payload.parcelNumber ?? payload.shipmentId);
  const current = isRecord(payload.status) ? payload.status : {};
  return payload.parcelSearchType === 'BY_SHIPMENT_ID' && clean(payload.shipmentOriginalCode) === code
    && /^\d{14}$/.test(parcel) && parcel !== code && known(current.countryCode).toUpperCase() === country ? parcel : null;
}

/** Whether the guest API answers with no parcel at all, as it does with HTTP 200 for some numbers it does not hold. */
function namesNoParcel(payload: JsonObject): boolean {
  const empty = (value: unknown): boolean => value == null || (Array.isArray(value) ? value.length === 0 : isRecord(value) && Object.values(value).every(empty));
  return payload.parcelSearchType === 'BY_CUSTOMER_REFERENCE_NUMBER'
    && [payload.parcelNumber, payload.shipmentId, payload.receiver, payload.status, payload.parcelHistory, payload.parcelEvents].every(empty);
}

export function parseDPDTrackingApi(
  payload: unknown,
  trackingNumber: string,
  postcodeVerified?: boolean,
  /** The zone of a clock DPD names none for: the unit's, Swiss time by default. */
  zone: string = TIMEZONE,
): CarrierResult {
  if (!isRecord(payload)) throw new DPDAPIError('DPD guest API returned an invalid response');
  if (namesNoParcel(payload)) throw new DPDTrackingError();
  if (clean(payload.parcelNumber ?? payload.shipmentId) !== trackingNumber) {
    throw new SchemaError('DPD', 'DPD did not return the requested parcel');
  }
  const history = Array.isArray(payload.parcelHistory) ? payload.parcelHistory.filter(isRecord) : [];
  // A verified lookup lists each movement twice: in `parcelEvents` with its
  // wording, place and scan code but a bare Swiss wall clock, and in
  // `parcelHistory` with the enumeration and DPD's offset for that scan. A
  // scan takes the offset of the history entry at the same wall clock, so the
  // repeated autumn hour keeps its instant; without one it is read in the unit's zone.
  // Only a scan alone at its wall clock with a single entry there is paired
  // and lent that entry's stage. Otherwise nothing says which entry is whose:
  // the scans share an offset only when every entry there names the same zone.
  const parcelEvents = Array.isArray(payload.parcelEvents) ? payload.parcelEvents.filter(isRecord) : [];
  const scanWallClock = (raw: JsonObject) => `${clean(raw.date)}T${clean(raw.time)}`;
  const entriesAt = new Map<string, JsonObject[]>();
  for (const raw of history) {
    const wallClock = clean(raw.eventDateAndTime).slice(0, 19);
    if (wallClock) entriesAt.set(wallClock, [...(entriesAt.get(wallClock) ?? []), raw]);
  }
  const scansAt = new Map<string, number>();
  for (const raw of parcelEvents) {
    const wallClock = scanWallClock(raw);
    scansAt.set(wallClock, (scansAt.get(wallClock) ?? 0) + 1);
  }
  const scans: CarrierEvent[] = [];
  const seen = new Set<string>();
  const append = (event: CarrierEvent) => {
    const key = JSON.stringify([event.time ?? '', event.location ?? '', event.description ?? '']);
    if (!seen.has(key)) {
      seen.add(key);
      scans.push(event);
    }
  };
  // Only the fields below leave a scan. `podUrl` embeds the parcel number, and
  // `pudoId`, `buShortName` and `depotCountry` are DPD's own routing data: a
  // scan's `pudoId` only finds the address of the shop holding the parcel.
  for (const raw of parcelEvents) {
    const code = scanCode(raw.eventType);
    const wallClock = scanWallClock(raw);
    const entries = entriesAt.get(wallClock) ?? [];
    const twin = entries.length === 1 && scansAt.get(wallClock) === 1 ? entries[0] : undefined;
    const zoneId = new Set(entries.map((entry) => clean(entry.eventDateAndTimeZoneId))).size === 1
      ? entries[0]?.eventDateAndTimeZoneId
      : null;
    const description = clean(textual(raw.translation) ?? textual(raw.eventTypeText) ?? apiDescription(raw.eventType))
      || 'Tracking update';
    const own = wordedScanStage(code, description) ?? apiStage(code);
    const stage = own ?? (twin ? apiStage(twin.description) : null);
    append({
      time: apiEventTime(zone, raw.date, raw.time, zoneId, null),
      location: apiLocation(raw),
      description,
      ...(stage ? { stage } : {}),
      ...(startsReturn(own ? code : twin?.description) ? { return_state: 'under_way' as const } : {}),
      ...(code ? { provider_code: code } : {}),
    });
  }
  if (scans.length === 0) {
    const timeOf = (raw: JsonObject) => apiEventTime(zone, raw.eventDateAndTime, '', raw.eventDateAndTimeZoneId);
    // DPD dates the hand-over anew when its unit in another country takes the parcel. Dated
    // after a later milestone, it is that hand-off between units, made in transit.
    const firstMove = Math.min(...history.filter((raw) => {
      const code = scanCode(raw.description);
      return Object.hasOwn(API_LABELS, code) && code !== 'ORDER_CREATED' && code !== 'PARCEL_HANDED' && !NOTICE_SCANS.has(code);
    }).map((raw) => Date.parse(timeOf(raw))).filter(Number.isFinite));
    for (const raw of history) {
      const code = scanCode(raw.description);
      const time = timeOf(raw);
      const stage = code === 'PARCEL_HANDED' && Date.parse(time) > firstMove ? 'in_transit' : apiStage(code);
      append({
        time,
        location: apiLocation(raw),
        description: apiDescription(raw.description),
        ...(stage ? { stage } : {}),
        ...(startsReturn(code) ? { return_state: 'under_way' as const } : {}),
        ...(code ? { provider_code: code } : {}),
      });
    }
  }
  const current = isRecord(payload.status) ? payload.status : {};
  const currentDescription = current.description;
  const declared = apiStage(currentDescription);
  // The proof-of-delivery scan follows the delivery scan by minutes, with no
  // place. Next to it the paperwork adds nothing, and as the newest event its
  // wording, which no rule maps, would become the summary and the apps'
  // current stage. Alone it proves the delivery only when the enumeration
  // says delivered; otherwise (a return, say) it would hide the real state.
  const deliveryScanned = scans.some((event) => (
    event.stage === 'delivered' && !PROOF_OF_DELIVERY_SCANS.has(event.provider_code ?? '')
  ));
  const events = newestFirst(scans.flatMap((event) => {
    if (!PROOF_OF_DELIVERY_SCANS.has(event.provider_code ?? '')) return [event];
    return deliveryScanned || declared !== 'delivered' ? [] : [{ ...event, stage: 'delivered' }];
  }));
  // Oldest first, a notice keeps the stage of the scan before it, read as the sync reads
  // that scan. It never becomes the summary. The origin depot's inbound scan, before anything
  // moved the parcel, is DPD taking it over; after a collection or an import it moves the parcel on.
  // So does the collection scan (PKY) after the sender's hand-in at a pickup point: it is the
  // driver's collection from the point, beside DODEH. The collection to come (PKO) once the parcel has moved, as after
  // that hand-in, leaves it at the stage it had: it waits at the point for the driver. The parcel taken back to the depot (DLR), or held
  // there as nobody could take it (DLW), right after a missed round is that round's end, not another attempt. SPL, worded like IN_TRANSIT, right
  // after the origin depot's inbound scan is the parcel leaving that depot, as DPD's own status then
  // says: kept at the depot's stage, it would leave the parcel's in-transit status without a scan.
  let previous: Stage = 'registered';
  let previousScan = '';
  for (const event of [...events].reverse()) {
    if (NOTICE_SCANS.has(event.provider_code ?? '')) {
      Object.assign(event, { stage: previous, stage_source: 'none' });
      continue;
    }
    const back = isBackAtDepot(event.provider_code ?? '', event.description ?? '');
    if (previous === 'failed_attempt' && back) Object.assign(event, { stage: previous, stage_source: 'none' });
    else {
      // Held at the depot straight from its round, with no scan of the miss: these words are the only ones that tell it.
      if (event.provider_code === 'DLW' && back && previous === 'out_for_delivery') event.stage = 'failed_attempt';
      if (event.provider_code === 'ORI' && !event.stage && previous === 'registered') event.stage = 'accepted';
      if (event.provider_code === 'PKY' && event.stage === 'accepted' && previous !== 'registered') event.stage = 'in_transit';
      if (event.provider_code === 'PKO' && previous !== 'registered') event.stage = previous;
      if (event.provider_code === 'SPL' && !event.stage && previousScan === 'ORI') event.stage = 'in_transit';
      previous = (event.stage as Stage | undefined) ?? classifyWording(event.description ?? '').stage;
    }
    previousScan = event.provider_code ?? '';
  }
  // DPD's status says the parcel goes back: the depot, the round and the delivery after the scan that says so are its
  // sender's, not a parcel its recipient has.
  const goesBack = startsReturn(currentDescription);
  if (goesBack) {
    const start = events.map((scan) => scan.return_state).lastIndexOf('under_way');
    // Without the scan that starts it, the newest scan at least is on the way back.
    const newest = events.findIndex((event) => event.stage_source !== 'none');
    for (const event of start >= 0 ? events.slice(0, start) : newest >= 0 ? [events[newest]!] : []) {
      if (event.stage_source === 'none') continue;
      Object.assign(event, onReturnLeg((event.stage as Stage | undefined) ?? classifyWording(event.description ?? '').stage), { provider_leg: 'return' });
    }
  }
  const summary = events.find((event) => !NOTICE_SCANS.has(event.provider_code ?? ''));
  // The enumeration can stay on the round after its driver left the parcel at a pickup point, where it then waits,
  // and on the return after the sender got the parcel back. It counts a parcel taken off the round for the recipient's
  // own instruction as a failed delivery too, though no door was tried.
  const stage = declared === 'out_for_delivery' && summary?.stage === 'ready_for_pickup' ? 'ready_for_pickup'
    : declared === 'failed_attempt' && summary && isInstructedScan(summary.provider_code ?? '', summary.description ?? '') ? 'in_transit'
    : goesBack && summary?.stage === 'returned' ? 'returned' : declared;
  // Without a stage from the enumeration, the summary's own stage is the parcel's: its wording alone
  // can read otherwise, a hand-off between units as acceptance, a hand-in at a pickup point as transit.
  const currentStage = stage ?? (summary?.stage as Stage | undefined) ?? null;
  const statusText = summary?.description || apiDescription(currentDescription)
    || 'Tracking information received';
  const status = apiStatus(currentDescription, statusText, events.length > 0);
  const sender = apiSender(payload, current);
  const pickupPoint = apiPickupPoint(payload, current, stage);
  const pickupPass = isRecord(payload.pickupPassParcelShop) ? payload.pickupPassParcelShop : {};
  const pickupCode = currentStage === 'ready_for_pickup' ? known(pickupPass.pinCode) : '';
  const weight = apiWeight(payload.weight);
  const deliveredAt = status === 'delivered'
    ? events.find((event) => event.stage === 'delivered' && event.stage_source !== 'none')?.time
    : undefined;
  // Only the newest notice counts, so an undated or unreadable one leaves no
  // older day behind. A day that a later scan has passed, or a parcel waiting
  // at a pickup point, ends the notice. The payload's own estimate wins; a
  // notice for that same day can only add the email's window.
  // The email of the round's window, which names no day, holds for its own day while the parcel is on that round.
  const notice = events.find((event) => DELIVERY_NOTICE.test(event.description ?? '') || ROUND_NOTICE.test(event.description ?? ''));
  const announced = !notice ? null : DELIVERY_NOTICE.test(notice.description ?? '') ? noticeEstimate(notice.description ?? '')
    : currentStage === 'out_for_delivery' ? roundWindow(notice) : null;
  const newestDay = /^\d{4}-\d{2}-\d{2}/.exec(events[0]?.time ?? '')?.[0];
  const forecast = announced && stage !== 'ready_for_pickup' && !(newestDay && announced.slice(0, 10) < newestDay)
    ? announced : null;
  const listed = expectedDelivery(payload);
  // A notice whose day is read is a forecast, not a scan: that day is the estimate, or has
  // lapsed. One without a readable day stays, the only place its words are kept.
  const timeline = events.filter((event) => !(NOTICE_SCANS.has(event.provider_code ?? '') && DELIVERY_NOTICE.test(event.description ?? '') && noticeEstimate(event.description ?? '')));
  // Never projected: the recipient's e-mail address, phone, position and door
  // codes, the sender's id and address, `customerReference1/2`, `podUrl` and
  // `product`, which can hold the recipient's delivery preference.
  const result: CarrierResult = {
    status,
    ...(currentStage ? { current_stage: currentStage } : {}),
    last_status_text: statusText,
    last_update: timeline[0]?.time || apiEventTime(
      zone,
      current.eventDateAndTime,
      '',
      current.eventDateAndTimeZoneId,
    ) || null,
    // While the parcel waits at a pickup point, DPD still sends the day it was due.
    expected_delivery: status === 'delivered' || status === 'exception' || currentStage === 'ready_for_pickup' ? null
      : listed && listed !== forecast?.slice(0, 10) ? listed : forecast ?? listed,
    events: timeline,
    source: 'mydpd_guest_api',
    delivery_date: optionalText(payload.deliveryDate),
    delivery_time_from: optionalText(payload.deliveryTimeFrom),
    delivery_time_to: optionalText(payload.deliveryTimeTo),
    is_predictive_date: Boolean(payload.isPredictiveDate),
    ...(sender ? { sender_name: sender } : {}),
    ...apiRecipient(payload),
    ...(pickupPoint ? { pickup_point: pickupPoint } : {}),
    ...(pickupCode ? { pickup_code: pickupCode } : {}),
    ...(weight !== null ? { weight_kg: weight } : {}),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
  };
  if (postcodeVerified !== undefined) result.dpd_postcode_verified = postcodeVerified;
  return result;
}

/** Guard automatic scope confirmation and the German, Belgian, Dutch, Hungarian, Italian and Brazilian direct services. */
function requireGuestActivity(payload: JsonObject, result: CarrierResult): void {
  if (!isRecord(payload.status) || !known(payload.status.description)) {
    throw new SchemaError('DPD', 'DPD returned no usable shipment status');
  }
  const validClock = (value: string): boolean => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)
    && isoTime(value, 'UTC') !== null;
  for (const field of ['parcelHistory', 'parcelEvents'] as const) {
    const rows = payload[field];
    if (rows === undefined) continue;
    if (!Array.isArray(rows) || rows.length > 1_000 || rows.some((row) => !isRecord(row))) {
      throw new SchemaError('DPD', 'DPD returned invalid tracking history');
    }
    for (const row of rows.filter(isRecord)) {
      const clock = field === 'parcelHistory'
        ? known(row.eventDateAndTime) : `${known(row.date)}T${known(row.time)}`;
      const description = field === 'parcelHistory'
        ? known(row.description) : firstText(row.translation, row.eventTypeText, row.eventType);
      if (!description || !validClock(clock)) {
        throw new SchemaError('DPD', 'DPD returned an incomplete tracking event');
      }
    }
  }
  // An identity echo or a summary without activity does not establish a parcel.
  if (!result.events?.length) throw new IndeterminateError('DPD', 'DPD returned no shipment activity');
}

/**
 * Whether no DPD unit claims a parcel the guest service holds: its business unit is not one whose
 * network claims what it sent, and DPD places it in Belgium or in a country without a unit that
 * answers for it. Without the recipient's postcode the reply names no destination, so a parcel
 * not yet at its delivery depot sits in the sender's country, as a domestic parcel always does.
 */
function unclaimed(payload: JsonObject, sender: string): boolean {
  if (CLAIMING_SENDERS.has(sender)) return false;
  const country = known(isRecord(payload.status) ? payload.status.countryCode : undefined).toUpperCase();
  return /^[A-Z]{2}$/.test(country) && !ANSWERING_COUNTRIES.has(country);
}

/**
 * Whether the text shows the requested parcel number as a whole number: its fourteen digits
 * alone or followed by their check character, never inside a longer number.
 */
function namesParcel(text: string, trackingNumber: string): boolean {
  return (text.match(/[0-9A-Z]+/gi) ?? []).some((token) => dpdParcelNumber(token.toUpperCase()) === trackingNumber);
}

/** An element's words with its text nodes kept apart, so neighbouring elements never run into one number. */
function spacedText($: CheerioAPI, element: Cheerio<AnyNode>): string {
  return clean(element.find('*').addBack().contents().filter((_, node) => node.nodeType === 3)
    .toArray().map((node) => $(node).text()).join(' '));
}

const PAGE_MISS = /no parcel|not found|nicht gefunden|aucun colis/i;

/** How many timelines a panel holds: its lists of steps and its status blocks, each counted once. */
function timelineCount($: CheerioAPI, panel: Cheerio<AnyNode>): number {
  const roots = new Set<AnyNode>();
  panel.find('li.content-item-track, .parcelStatus, .gray-out').each((_, node) => {
    const element = $(node);
    const root = element.closest('.parcelStatus')[0] ?? element.parent()[0];
    if (root) roots.add(root);
  });
  return [...roots].filter(root => ![...roots].some(other => other !== root && contains(other, root))).length;
}

export function parseDPDTrackingHtml(html: string, trackingNumber: string): CarrierResult {
  if (/Just a moment|cf-mitigated|Enable JavaScript and cookies/i.test(html)) {
    throw new DPDChallengeError();
  }
  const $ = load(html);
  $('script, style').remove();
  if (!namesParcel(spacedText($, $('body')), trackingNumber)) {
    throw new SchemaError('DPD', 'DPD did not return the requested parcel');
  }
  const events: CarrierEvent[] = [];
  // Bind each timeline to the nearest enclosing panel that identifies a parcel, and refuse one
  // that does not name the requested parcel. The panel may also name a sibling parcel of the
  // shipment or a reference of the same shape, so other numbers beside it do not unbind it, unless
  // it holds several timelines: then which one is the requested parcel's is unknown.
  const panelNumbers = new Map<AnyNode, Set<string>>();
  for (const element of $('li.content-item-track, .parcelStatus, .gray-out').toArray()) {
    let panel = $(element).parent();
    let bound = false;
    while (panel[0]) {
      let numbers = panelNumbers.get(panel[0]);
      if (!numbers) {
        const identity = panel.clone();
        identity.find('nav, aside, footer, form, [class*="recent" i], li.content-item-track, .gray-out').remove();
        const tokens = spacedText($, identity).match(/[0-9A-Z]+/gi) ?? [];
        numbers = new Set(tokens.flatMap(token => dpdParcelNumber(token.toUpperCase()) ?? []));
        panelNumbers.set(panel[0], numbers);
      }
      if (numbers.size) {
        bound = numbers.has(trackingNumber) && (numbers.size === 1 || timelineCount($, panel) === 1);
        break;
      }
      panel = panel.parent();
    }
    if (!bound) throw new SchemaError('DPD', 'DPD returned an unidentified or different tracking panel');
  }
  $('li.content-item-track').each((_, element) => {
    const row = $(element);
    const description = clean(row.find('.entry-body').text());
    if (!description) return;
    const date = clean(row.find('.entry-date').text());
    const clock = clean(row.find('.entry-time').text());
    const day = clock ? null : pageDay(date);
    events.push({
      ...(day ? { local_time: day } : { time: eventTime(date, clock) }),
      location: clean(row.find('.place-track').text()),
      description,
    });
  });
  if (events.length === 0) {
    // The summary shows each step's date alone, oldest first.
    $('.parcelStatus .row').each((_, element) => {
      const row = $(element);
      const date = /\d{1,2}\.\d{1,2}\.\d{4}/.exec(clean(row.text()))?.[0] ?? '';
      const description = clean(row.find('.col-xs-7').text())
        || clean(row.text()).replace(date, '').trim();
      const day = pageDay(date);
      if (day && description) events.push({ local_time: day, location: '', description });
    });
    events.reverse();
  }
  const labels = $('.gray-out').map((_, element) => clean($(element).text())).get().filter(Boolean);
  if (events.length === 0 && labels.length === 0) {
    // Steps and status labels win over not-found wording, which a banner or help text can carry.
    const messages = $('.alert, [role="alert"], .parcelStatus').filter((_, node) => !$(node).closest('footer, nav, aside').length)
      .map((_, node) => spacedText($, $(node))).get();
    if (messages.some(message => /(?:service|tracking).*temporarily unavailable/i.test(message))) {
      throw new TransportError('DPD', 'DPD tracking is temporarily unavailable');
    }
    if (messages.some(message => PAGE_MISS.test(message))) {
      return {
        status: 'unknown',
        last_status_text: 'No parcel found',
        last_update: null,
        expected_delivery: null,
        events: [],
      };
    }
    throw new SchemaError('DPD', 'DPD returned a page without the parcel\'s tracking');
  }
  const statusText = events[0]?.description ?? labels.at(-1) ?? 'Tracking information received';
  return {
    status: wordingStatus(statusText, events.length > 0),
    last_status_text: statusText,
    last_update: events[0]?.time || null,
    ...(!events[0]?.time && events[0]?.local_time ? { last_update_local: events[0].local_time } : {}),
    expected_delivery: null,
    events,
  };
}

function durationSeconds(value: unknown, fallback: number): number {
  const match = /^(\d+)s?$/.exec(typeof value === 'string' || typeof value === 'number' ? String(value) : '');
  return match ? Number(match[1]) : fallback;
}

/** `shared`, for as long as the lookup waiting on it is live: its own signal ends the wait, not the shared work. */
async function whileLive<T>(shared: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let leave!: () => void;
  const left = new Promise<never>((_resolve, reject) => { leave = () => reject(signal.reason); });
  signal.addEventListener('abort', leave, { once: true });
  try {
    return await Promise.race([shared, left]);
  } finally {
    signal.removeEventListener('abort', leave);
  }
}

export interface DPDTrackerOptions {
  /** Guest service country; the existing Swiss adapter remains the default. */
  country?: DPDCountry;
  /**
   * Files lookups under the DPD group's own name, read under Belgium's selector, and recognizes
   * only a parcel no unit claims. It takes the place of `country`.
   */
  group?: boolean;
  timeoutMs?: number;
  /** Whole-lookup budget; defaults to both tiers plus the solver's own allowance. */
  budgetMs?: number;
  fetcher?: typeof fetch;
  trawl?: TrawlClient | null;
  recorder?: StepRecorder;
  userAgent?: string;
  /** A further German tier, ahead of the guest tier when no postcode is given. */
  app?: DPDAppTier;
  /** Finds the address and hours of the Pickup shop a parcel waits at, by its PUDO id. */
  shops?: DPDParcelShops;
  /**
   * Tracks a parcel the German tiers place in another country, from that country's code, with the
   * tier's own reply when it has one.
   */
  abroad?: DPDAbroad;
  /** The carrier that delivers a parcel the guest tier places in another country from its delivery depot on, by that country's code. */
  handsTo?: Readonly<Record<string, string>>;
}

export type DPDAbroad = (number: string, country: string, context: TrackingContext, reply?: CarrierResult) => Promise<CarrierResult>;

export interface DPDParcelShops {
  /** The shop, or nothing when it is not found in time; only the signal ends it with an error. */
  parcelShop(id: string, options: { signal: AbortSignal; timeoutMs: number }): Promise<DpdParcelShop | undefined>;
}

export interface DPDAppTier {
  /**
   * `leads` when the guest tier is still to come and needs time left. `postcode` is empty when none was given.
   * `waiting`, given to a leading tier, is called when the lookup starts waiting for the tier's session to open.
   * `stop` aborts when the lookup has its answer without the tier, which then reads nothing more.
   */
  run(number: string, context: {
    signal: AbortSignal; stop: AbortSignal; timeoutMs: number; leads: boolean; postcode: string; waiting?: () => void;
  }): Promise<CarrierResult>;
  /** The failures of either tier the other may answer after. */
  recovers(error: unknown): boolean;
}

export class DPDTracker {
  readonly country: DPDCountry;
  private readonly unit: DPDUnit;
  readonly timeoutMs: number;
  readonly budgetMs: number;
  private readonly fetcher?: typeof fetch;
  private readonly trawl: TrawlClient | null;
  private readonly recorder?: StepRecorder;
  private readonly userAgent: string;
  private readonly app?: DPDAppTier;
  private readonly shops?: DPDParcelShops;
  private readonly abroad?: DPDAbroad;
  private readonly handsTo?: Readonly<Record<string, string>>;
  #accessToken = '';
  #accessTokenExpiresAt = 0;
  #basicToken = '';
  #installationFid = '';
  #installationToken = '';
  #installationExpiresAt = 0;
  #tokenRefresh: { token: Promise<string>; owner: AbortSignal } | null = null;
  #tokenFailure: { error: unknown; until: number } | null = null;

  constructor(options: DPDTrackerOptions = {}) {
    this.country = options.group ? 'BE' : options.country ?? 'CH';
    this.unit = options.group ? GROUP : UNITS[this.country];
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.budgetMs = options.budgetMs ?? this.timeoutMs * 2 + SOLVER_ALLOWANCE_MS;
    this.fetcher = options.fetcher;
    this.trawl = options.trawl ?? null;
    this.recorder = options.recorder;
    this.userAgent = userAgentOf(options.userAgent);
    this.app = options.app;
    this.shops = options.shops;
    this.abroad = options.abroad;
    this.handsTo = options.handsTo;
  }

  async fetch(raw: string, postcode = '', context: TrackingContext = {}): Promise<CarrierResult> {
    // Labels print a check character after the fourteen digits; the API takes the digits. A shipment id names its parcel.
    const trackingNumber = dpdParcelNumber(raw) ?? dpdShipmentParcel(raw);
    if (!trackingNumber) {
      // Named after the unit, as Jadlog and BRT print their own names on the parcels the group carries.
      const { name } = this.unit;
      throw new InvalidInputError('DPD', `${name.startsWith('DPD') ? 'DPD' : name} tracking numbers must contain 14 digits, with or without their check character`);
    }
    // DPD checks the postcode against the recipient's, and the service this
    // adapter asks also answers for parcels delivered in other countries: any
    // country's postcode goes through. The German unit reads German deliveries.
    // DPD Hungary's, DPD Argentina's and Jadlog's catalog entries ask for none.
    const resolvedPostcode = deliveryPostcodeText(postcode);
    if (resolvedPostcode && !(this.country === 'DE' ? /^\d{5}$/ : DELIVERY_POSTCODE).test(resolvedPostcode)) {
      throw new InvalidInputError('DPD', this.country === 'DE'
        ? 'DPD postcode must contain exactly 5 digits'
        : 'DPD postcode must be 3 to 12 letters and digits with a digit, in groups joined by a space or hyphen');
    }
    // One signal and one clock for both tiers and the guest login they share with `recognizes`.
    const { carrier } = this.unit;
    const lookup = lookupBudget(context, this.budgetMs, carrier);
    const pageRecovers = (error: unknown): boolean => {
      const kind = carrierErrorKind(error);
      return !context.signal?.aborted && kind !== null && PAGE_RECOVERS.has(kind);
    };
    const { app, abroad } = this;
    let answeredAbroad = false;
    const appRecovers = (error: unknown): boolean => !context.signal?.aborted && app!.recovers(error);
    // Without a postcode the app's scans are the richer history; with one, the
    // guest tier's verified reply comes first.
    const appLeads = app !== undefined && !resolvedPostcode;
    // The guest tier's reply, kept for its step when it was asked beside the app.
    let guest: Promise<CarrierResult> | undefined;
    const guestReply = () => guest ??= this.apiFetch(trackingNumber, resolvedPostcode, lookup);
    /**
     * While the app's session opens, the guest tier is asked beside it, not
     * while a host's store gives back a saved session. A parcel the guest tier
     * does not know, or places in another country, the app does not answer
     * either: the app stops waiting, reads nothing once its session opens, and
     * the guest tier's step reports it. Otherwise the app keeps waiting, because
     * the guest tier's reply without a postcode is a summary: one entry per
     * milestone, without places, registration, repeated delivery attempts and
     * failures, or the parcel's size. Its clocks and wording also differ from
     * the app's scans, so a consumer that stored it would keep both versions of
     * a scan once a later lookup reads the app. The reply serves the guest
     * tier's step if the session does not open in time. A failed reply is
     * asked again there.
     */
    const besideGuest = (stop: AbortController): Promise<never> => {
      const reply = guestReply();
      const pending = new Promise<never>(() => {});
      return reply.then(() => pending, (error: unknown) => {
        if (!app!.recovers(error)) {
          const stopped = new IndeterminateError('DPD Germany', 'DPD Germany app session is still opening', { reason: DPD_DE_SESSION_OPENING });
          stop.abort(stopped);
          throw stopped;
        }
        if (guest === reply) guest = undefined;
        return pending;
      });
    };
    const appStep = (leads: boolean) => ({
      id: 'app',
      ...(leads ? {} : { recovers: appRecovers }),
      run: ({ signal, remainingMs }: { signal: AbortSignal; remainingMs: number }) => {
        const stop = new AbortController();
        const tier = { signal, stop: stop.signal, timeoutMs: remainingMs, leads, postcode: resolvedPostcode };
        if (!leads) return app!.run(trackingNumber, tier);
        let waiting!: () => void;
        const opening = new Promise<void>((resolve) => { waiting = resolve; });
        return Promise.race([app!.run(trackingNumber, { ...tier, waiting }), opening.then(() => besideGuest(stop))]);
      },
    });
    const result = await runSteps<CarrierResult>({
      carrier, budgetMs: lookup.budgetMs, signal: lookup.signal, recorder: this.recorder,
    }, [
      ...(appLeads ? [appStep(true)] : []),
      {
        id: 'direct',
        ...(appLeads ? { recovers: appRecovers } : {}),
        run: () => guestReply().catch((error: unknown) => {
          // The signal ends the guest tier a moment before the runner counts
          // the budget as spent: the tier reports the budget itself, so the
          // page is not entered in between.
          if (lookup.signal.aborted && pageRecovers(error)) {
            throw new BudgetExceededError(carrier, lookup.budgetMs, { cause: error });
          }
          throw this.reported(error);
        }),
      },
      ...(this.country === 'CH' ? [{
        id: 'page',
        recovers: pageRecovers,
        run: ({ previousError }: { previousError?: unknown }) => this.pageFetch(trackingNumber, previousError !== undefined, lookup),
      }] : app && !appLeads ? [appStep(false)] : []),
      // After either tier places the parcel in another country.
      ...(abroad ? [{
        id: 'abroad',
        recovers: (error: unknown) => error instanceof DpdOtherCountryError,
        run: async ({ signal, remainingMs, previousError }: { signal: AbortSignal; remainingMs: number; previousError?: unknown }) => {
          const placed = previousError as DpdOtherCountryError;
          const answer = await abroad(trackingNumber, placed.country, { signal, budgetMs: remainingMs }, placed.reply);
          answeredAbroad = answer !== placed.reply;
          return answer;
        },
      }] : []),
    ]);
    // An answer from abroad keeps the link of the source that gave it.
    if (answeredAbroad) return result;
    result.tracking_url = this.country === 'DE'
      ? `https://tracking.dpd.de/status/en_US/parcel/${trackingNumber}`
      : this.country === 'BE'
        ? `https://www.dpdgroup.com/be/mydpd/my-parcels/track?parcelNumber=${trackingNumber}`
        : this.country === 'NL' || this.country === 'HU'
          ? `https://www.dpdgroup.com/${this.country.toLowerCase()}/mydpd/my-parcels/search?parcelNumber=${trackingNumber}`
          : this.country === 'IT'
            ? `https://www.mybrt.it/it/mybrt/my-parcels/search?parcelNumber=${trackingNumber}`
            // Jadlog's own page shows a parcel only after a CAPTCHA: its search page is the link.
            : this.country === 'BR' ? JADLOG_SEARCH_URL
              // The link DPD Argentina's tracking box opens.
              : this.country === 'AR' ? `https://www.dpdgroup.com/ar/mydpd/my-parcels/track?lang=ES&parcelNumber=${trackingNumber}`
                : dpdTrackingUrl(trackingNumber);
    return result;
  }

  /**
   * The guest service alone, for a number one of DPD's units issues itself that the service names
   * whole as the parcel, such as DPD Poland's thirteen-digit waybill with its letter: no postcode,
   * page, app or step abroad, and no link, which the caller's tracker sets.
   */
  async guest(number: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const lookup = lookupBudget(context, this.budgetMs, this.unit.carrier);
    try {
      return await this.apiFetch(number, '', lookup);
    } catch (error) {
      throw this.reported(error);
    }
  }

  /**
   * Whether the guest reply establishes activity in this tracker's country for
   * a 14-digit number, or the one a shipment id holds, or for Belgium that its
   * business unit sent the parcel.
   * The group-wide identity match alone must not promote another country's
   * parcel to this carrier id. Missing evidence is inconclusive.
   * The group's own entry knows only a parcel no unit claims (`unclaimed()`), so the
   * group's answer does not leave it with none.
   * Guest API only, never the page tier. A positive not-found (a details 404,
   * or a 400 typed `PARCEL_NOT_FOUND`) is false; any other failure, another
   * 400 included, stays a failure.
   */
  async recognizes(raw: string, context: TrackingContext = {}): Promise<boolean> {
    const trackingNumber = dpdParcelNumber(raw) ?? dpdShipmentParcel(raw);
    if (!trackingNumber) return false;
    const { unit } = this;
    const lookup = lookupBudget(context, this.budgetMs, unit.carrier);
    try {
      const payload = await this.detailsWithFreshToken(trackingNumber, undefined, lookup);
      if (clean(payload.parcelNumber ?? payload.shipmentId) !== trackingNumber) return false;
      if (unit.sender || unit.unclaimed) {
        // A parcel sent from elsewhere is placed in Belgium on its way to a Belgian recipient:
        // Belgium is no evidence of who sent it.
        const sender = known(payload.shipmentBUCode);
        const named = /^\d{3}$/.test(sender) && sender !== '000';
        if (!named) throw new IndeterminateError(unit.name, 'DPD named no business unit for the parcel');
        if (unit.unclaimed ? !unclaimed(payload, sender) : sender !== unit.sender) return false;
      } else {
        const current = isRecord(payload.status) ? payload.status : {};
        const country = known(current.countryCode).toUpperCase();
        if (/^[A-Z]{2}$/.test(country) && country !== this.country) return false;
        if (country !== this.country) {
          throw new IndeterminateError(unit.name, `DPD returned no ${unit.adjective} country evidence`);
        }
      }
      requireGuestActivity(payload, parseDPDTrackingApi(payload, trackingNumber, undefined, unit.zone));
      return true;
    } catch (error) {
      if (error instanceof DPDTrackingError) return false;
      throw this.reported(error);
    }
  }

  /**
   * Whether the guest reply places a parcel at a delivery depot of `unit`'s country or past it,
   * for a DPD unit with a tracker of its own but no guest selector, such as DPD France: a parcel
   * sent from another country there carries that country's number. Before the delivery depot, the
   * status's country can be the sender's, so that is inconclusive, as is a reply naming no
   * country. Another country, or a positive not-found, is false.
   * A reply naming the unit's `sender` code as the shipment's business unit is the unit's
   * parcel wherever DPD places it. For `own` numbers, the layouts the unit issues itself, a
   * positive not-found is inconclusive: the unit's own tracker can hold a parcel the group's does not.
   */
  async deliversIn(raw: string, unit: { country: string; name: string; carrier: string; zone: string; sender?: string },
    context: TrackingContext = {}, own = false): Promise<boolean> {
    const trackingNumber = dpdParcelNumber(raw);
    if (!trackingNumber) return false;
    const lookup = lookupBudget(context, this.budgetMs, unit.carrier);
    try {
      const payload = await this.detailsWithFreshToken(trackingNumber, undefined, lookup);
      if (clean(payload.parcelNumber ?? payload.shipmentId) !== trackingNumber) return false;
      if (unit.sender && known(payload.shipmentBUCode) === unit.sender) {
        requireGuestActivity(payload, parseDPDTrackingApi(payload, trackingNumber, undefined, unit.zone));
        return true;
      }
      const current = isRecord(payload.status) ? payload.status : {};
      const country = known(current.countryCode).toUpperCase();
      if (/^[A-Z]{2}$/.test(country) && country !== unit.country) return false;
      if (country !== unit.country || !DELIVERY_SIDE.has(known(current.description).toUpperCase())) {
        throw new IndeterminateError(unit.name, `DPD placed the parcel at no delivery depot of ${unit.name}`);
      }
      requireGuestActivity(payload, parseDPDTrackingApi(payload, trackingNumber, undefined, unit.zone));
      return true;
    } catch (error) {
      if (error instanceof DPDTrackingError) {
        if (own) throw new IndeterminateError(unit.name, 'DPD\'s group service holds no parcel under the number');
        return false;
      }
      throw this.reported(error);
    }
  }

  /**
   * The parcel number the guest service files a sender's own code under, as BRT's are when it
   * labels a parcel again. Null when DPD does not answer with the parcel that code belongs to.
   * Guest API only; a positive not-found is null, and any other failure stays a failure.
   */
  async originalCodeParcel(raw: string, context: TrackingContext = {}): Promise<string | null> {
    const code = dpdParcelNumber(raw);
    if (!code) return null;
    const lookup = lookupBudget(context, this.budgetMs, this.unit.carrier);
    try {
      return dpdOriginalCodeParcel(await this.detailsWithFreshToken(code, undefined, lookup), code, this.country);
    } catch (error) {
      if (error instanceof DPDTrackingError) return null;
      throw this.reported(error);
    }
  }

  /**
   * The Swiss page and the German app can answer after Cloudflare's challenge
   * or DPD's rate limit, so those stay inconclusive for them. Belgium, the
   * Netherlands, Hungary, Italy, Brazil and Argentina have no tier after the guest API, and report them as what they are.
   */
  private reported(error: unknown): unknown {
    if (!GUEST_ONLY.has(this.country) || !(error instanceof Error)) return error;
    if (CHALLENGED.has(error)) {
      return new DPDChallengeError('DPD returned a Cloudflare challenge to its guest API', { cause: error });
    }
    return error instanceof DPDAPIHttpError && error.status === 429
      ? new RateLimitedError('DPD', error.retryAfterHeaderMs, undefined, { cause: error, status: 429 })
      : error;
  }

  private async apiFetch(trackingNumber: string, postcode: string, lookup: LookupBudget): Promise<CarrierResult> {
    let postcodeVerified: boolean | undefined;
    let payload: JsonObject;
    try {
      payload = await this.detailsWithFreshToken(trackingNumber, postcode || undefined, lookup);
      if (postcode) postcodeVerified = true;
    } catch (error) {
      if (!(error instanceof DPDAPIHttpError) || !postcode || error.status !== 400) throw error;
      payload = await this.detailsWithFreshToken(trackingNumber, undefined, lookup);
      postcodeVerified = false;
    }
    const result = parseDPDTrackingApi(payload, trackingNumber, postcodeVerified, this.unit.zone);
    const shopId = this.shops && result.current_stage === 'ready_for_pickup' ? pickupShopId(payload) : '';
    if (shopId) {
      // The reply names the shop, if at all, without its address and hours: the shop's own
      // record adds them. Without the record the result stays as it was.
      const shop = await this.pickupShop(shopId, lookup);
      const name = result.pickup_point || shop?.name.slice(0, 200);
      if (shop && name) result.pickup_point = `${name}\n${shop.address}`;
      if (shop?.hours && result.pickup_point) result.pickup_hours = shop.hours;
    }
    // The guest service can answer for another business unit. A selected
    // German adapter must not project explicit evidence for another country.
    if (this.country === 'DE' && isRecord(payload.status)) {
      const country = known(payload.status.countryCode).toUpperCase();
      if (/^[A-Z]{2}$/.test(country) && country !== 'DE') {
        // The reply goes with the error: it stands when no source abroad holds the parcel.
        let answer: CarrierResult | undefined;
        try {
          requireGuestActivity(payload, result);
          answer = result;
        } catch {
          // A reply without activity leaves the parcel placed abroad all the same.
        }
        throw new DpdOtherCountryError(country, answer);
      }
    }
    // BRT's unit reads a parcel once DPD places it in Italy: before that it can be another unit's.
    if (this.country === 'IT' && known(isRecord(payload.status) ? payload.status.countryCode : undefined).toUpperCase() !== 'IT') {
      throw new IndeterminateError(UNITS.IT.name, 'DPD returned no Italian country evidence');
    }
    // Jadlog's unit answers for the group: a parcel placed abroad under another unit's code is that unit's.
    if (this.country === 'BR' && isRecord(payload.status)) {
      const country = known(payload.status.countryCode).toUpperCase();
      if (/^[A-Z]{2}$/.test(country) && country !== 'BR' && known(payload.shipmentBUCode) !== JADLOG_UNIT) {
        throw new IndeterminateError(UNITS.BR.name, 'DPD placed another unit\'s parcel outside Brazil');
      }
    }
    if (this.country !== 'CH') requireGuestActivity(payload, result);
    const current = isRecord(payload.status) ? payload.status : {};
    const placed = known(current.countryCode).toUpperCase();
    if ((this.handsTo || this.country === 'CH') && DELIVERY_SIDE.has(known(current.description).toUpperCase())) {
      if (this.handsTo && Object.hasOwn(this.handsTo, placed)) result.delivery_carrier = this.handsTo[placed];
      // On a parcel going back, the depot that delivers is its sender's.
      if (!result.destination_country && /^[A-Z]{2}$/.test(placed)
        && !result.events?.some((event) => event.return_state || event.stage === 'returned')) result.destination_country = placed;
    }
    // Without verified scans DPD gives each milestone once, with its newest
    // date and no place: the scans between, and earlier rounds of a milestone,
    // are missing. Enabled providers may hold them.
    if (GUEST_ONLY.has(this.country) && !(Array.isArray(payload.parcelEvents) && payload.parcelEvents.some(isRecord))) {
      result.history_truncated = true;
    }
    return result;
  }

  /** The shop's record, within the budget less a moment for the lookup to answer without it. */
  private async pickupShop(id: string, lookup: LookupBudget): Promise<DpdParcelShop | undefined> {
    const timeoutMs = Math.min(this.timeoutMs, lookup.remainingMs()) - SHOP_RESERVE_MS;
    return timeoutMs > 0 ? this.shops!.parcelShop(id, { signal: lookup.signal, timeoutMs }) : undefined;
  }

  private async detailsWithFreshToken(trackingNumber: string, postcode: string | undefined, lookup: LookupBudget): Promise<JsonObject> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.accessToken(lookup);
      try {
        return await this.parcelDetails(trackingNumber, postcode, token, lookup);
      } catch (error) {
        if (!(error instanceof DPDAPIHttpError) || error.status !== 401 || attempt > 0) throw error;
        this.#accessToken = '';
        this.#accessTokenExpiresAt = 0;
      }
    }
    throw new DPDAPIError('DPD guest API authentication failed');
  }

  private async parcelDetails(
    trackingNumber: string,
    postcode: string | undefined,
    token: string,
    lookup: LookupBudget,
  ): Promise<JsonObject> {
    const url = new URL(`${DETAILS_BASE}/${encodeURIComponent(trackingNumber)}`);
    url.searchParams.set('parcelType', 'INCOMING');
    url.searchParams.set('businessUnit', this.unit.selector ?? `DPD-${this.country}`);
    url.searchParams.set('lang', 'en');
    url.searchParams.set('continueWithoutVerification', postcode ? 'false' : 'true');
    if (postcode) url.searchParams.set('dataForVerification', postcode);
    try {
      return await this.requestJson(url, '', {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': `myDPD/${CLIENT_VERSION} (Android)`,
      }, lookup, true);
    } catch (error) {
      // With a postcode, a 400 can be the postcode's refusal: `apiFetch` asks again without it.
      if (error instanceof DPDAPIHttpError && (error.status === 404
        || (error.status === 400 && !postcode && error.exceptionType === 'PARCEL_NOT_FOUND'))) {
        throw new DPDTrackingError();
      }
      throw error;
    }
  }

  private async accessToken(lookup: LookupBudget): Promise<string> {
    for (;;) {
      if (this.#accessToken && Date.now() < this.#accessTokenExpiresAt) return this.#accessToken;
      // Concurrent lookups share one refresh and its outcome. A failed guest
      // login is answered from memory for a short while, so a queue of lookups
      // during an outage does not replay the whole token chain one by one.
      // The refresh runs on the signal and budget of the lookup that started
      // it. Cut short by those, it proves nothing about DPD: it is not
      // remembered, and a lookup that shared it logs in itself.
      const shared = this.#tokenRefresh;
      if (shared) {
        try {
          return await whileLive(shared.token, lookup.signal);
        } catch (error) {
          if (lookup.signal.aborted) throw new DPDAPIError('DPD guest API is unreachable', { cause: error });
          if (!shared.owner.aborted) throw error;
          continue;
        }
      }
      if (this.#tokenFailure && Date.now() < this.#tokenFailure.until) throw this.#tokenFailure.error;
      const token = this.refreshAccessToken(lookup).then((value) => {
        this.#tokenFailure = null;
        return value;
      }, (error: unknown) => {
        if (!lookup.signal.aborted) this.#tokenFailure = { error, until: Date.now() + TOKEN_FAILURE_MEMORY_MS };
        throw error;
      }).finally(() => { this.#tokenRefresh = null; });
      this.#tokenRefresh = { token, owner: lookup.signal };
      return await token;
    }
  }

  private async refreshAccessToken(lookup: LookupBudget): Promise<string> {
    let payload: JsonObject | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const basicToken = this.#basicToken || await this.fetchBasicToken(lookup);
      try {
        payload = await this.requestJson(OAUTH_URL, '', {
          Authorization: `Basic ${basicToken}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': `myDPD/${CLIENT_VERSION} (Android)`,
        }, lookup);
        break;
      } catch (error) {
        if (!(error instanceof DPDAPIHttpError)
          || ![400, 401].includes(error.status)
          || attempt > 0) throw error;
        this.#basicToken = '';
      }
    }
    const token = clean(payload?.access_token);
    if (!token) throw new DPDAPIError('DPD guest API did not issue an access token');
    this.#accessToken = token;
    this.#accessTokenExpiresAt = Date.now()
      + Math.max(1, durationSeconds(payload?.expires_in, 3_600) - 60) * 1_000;
    return token;
  }

  private async fetchBasicToken(lookup: LookupBudget): Promise<string> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const [fid, installationToken] = await this.firebaseInstallation(lookup);
      try {
        const payload = await this.requestJson(REMOTE_CONFIG_URL, {
          appId: FIREBASE_APP_ID,
          appInstanceId: fid,
          appInstanceIdToken: installationToken,
          languageCode: 'en-US',
          countryCode: this.country,
          platformVersion: '36',
          appVersion: CLIENT_VERSION,
          packageName: ANDROID_PACKAGE,
          sdkVersion: '22.1.2',
          analyticsUserProperties: {},
        }, this.firebaseHeaders({ 'X-Goog-Firebase-Installations-Auth': installationToken }), lookup);
        const entries = isRecord(payload.entries) ? payload.entries : {};
        const token = clean(entries.basic_dpd_token);
        if (!token) throw new DPDAPIError('myDPD Remote Config omitted its guest credential');
        this.#basicToken = token;
        return token;
      } catch (error) {
        if (!(error instanceof DPDAPIHttpError)
          || ![401, 403].includes(error.status)
          || attempt > 0) throw error;
        this.#installationFid = '';
        this.#installationToken = '';
        this.#installationExpiresAt = 0;
      }
    }
    throw new DPDAPIError('myDPD Remote Config authentication failed');
  }

  private async firebaseInstallation(lookup: LookupBudget): Promise<[string, string]> {
    if (this.#installationFid
      && this.#installationToken
      && Date.now() < this.#installationExpiresAt) {
      return [this.#installationFid, this.#installationToken];
    }
    const bytes = randomBytes(17);
    bytes[0] = 0x70 | (bytes[0]! & 0x0f);
    const fid = bytes.toString('base64url').slice(0, 22);
    const payload = await this.requestJson(INSTALLATIONS_URL, {
      fid,
      appId: FIREBASE_APP_ID,
      authVersion: 'FIS_v2',
      sdkVersion: 'a:18.0.0',
    }, this.firebaseHeaders(), lookup);
    const auth = isRecord(payload.authToken) ? payload.authToken : {};
    const token = clean(auth.token);
    if (!token) throw new DPDAPIError('Firebase did not issue a myDPD installation token');
    this.#installationFid = clean(payload.fid) || fid;
    this.#installationToken = token;
    this.#installationExpiresAt = Date.now()
      + Math.max(1, durationSeconds(auth.expiresIn, 604_800) - 300) * 1_000;
    return [this.#installationFid, token];
  }

  private firebaseHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': FIREBASE_API_KEY,
      'X-Android-Package': ANDROID_PACKAGE,
      'X-Android-Cert': ANDROID_CERT,
      'User-Agent': this.userAgent,
      ...extra,
    };
  }

  private async requestJson(
    url: string | URL,
    data: JsonObject | string,
    headers: Record<string, string>,
    lookup: LookupBudget,
    retryRead = false,
  ): Promise<JsonObject> {
    // The request keeps its own timeout; the lookup's signal alone ends it at
    // the budget. A failure with that signal aborted is then the lookup's doing,
    // not DPD's, which is what the token refresh and the `direct` step need to
    // tell apart.
    const deadline = performance.now() + this.timeoutMs;
    let result;
    try {
      for (let attempt = 0; ; attempt++) {
        result = await fetchBounded(url, {
          method: 'POST',
          headers,
          body: typeof data === 'string' ? data : JSON.stringify(data),
          signal: lookup.signal,
        }, {
          provider: 'DPD guest API',
          timeoutMs: Math.max(1, Math.floor(deadline - performance.now())),
          maxBytes: MAX_BYTES,
          allowHttpError: true,
          fetcher: this.fetcher,
        });
        // Only the read-only parcel-details POST is replayed; auth requests are not.
        const pause = 1_000 + Math.floor(Math.random() * 2_000);
        const retryAfter = result.response.headers.get('retry-after');
        if (!retryRead || attempt > 0 || ![502, 503, 504].includes(result.response.status)
          || retryAfter !== null || Math.min(deadline, lookup.deadline) - performance.now() < pause + 1_000) break;
        await delay(pause, undefined, { signal: lookup.signal });
      }
    } catch (error) {
      throw new DPDAPIError('DPD guest API is unreachable', { cause: error });
    }
    // A 503 describes DPD's availability, so the page must not turn it into
    // an answer about the parcel or hold up the caller's other lookups.
    if (result.response.status === 503) throw new UpstreamHttpError('DPD guest API', 503);
    const challenged = <T extends Error>(error: T): T => {
      if (challengePage(result.response, result.bytes)) CHALLENGED.add(error);
      return error;
    };
    if (!result.response.ok) {
      throw challenged(new DPDAPIHttpError(
        result.response.status, exceptionType(result.bytes), retryAfterMs(result.response.headers.get('retry-after')),
      ));
    }
    let payload: unknown;
    try {
      payload = parseJsonBytes(result.bytes, 'DPD guest API');
    } catch (error) {
      throw challenged(new DPDAPIError('DPD guest API returned invalid JSON', { cause: error }));
    }
    if (!isRecord(payload)) throw new DPDAPIError('DPD guest API returned an invalid response');
    return payload;
  }

  private async pageFetch(trackingNumber: string, apiFailed: boolean, lookup: LookupBudget): Promise<CarrierResult> {
    const url = new URL(FETCH_BASE);
    url.searchParams.set('lang', 'en');
    url.searchParams.set('parcelNumber', trackingNumber);
    const trawl = this.trawl;
    let html: string;
    if (trawl) {
      html = await trawl.solve(url.toString(), {
        provider: 'The browser challenge solver',
        timeoutMs: Math.min(this.timeoutMs, lookup.remainingMs()),
        maxBytes: MAX_BYTES,
        fetcher: this.fetcher,
        signal: lookup.signal,
      });
    } else {
      try {
        html = await this.directGet(url, lookup);
      } catch (error) {
        if (!(error instanceof DPDChallengeError)) throw error;
        const prefix = apiFailed ? 'DPD guest API is unavailable and ' : 'DPD ';
        throw new DPDChallengeError(
          `${prefix}the web fallback requires a browser challenge solver; configure FLARESOLVERR_URL`,
          { cause: error },
        );
      }
    }
    return parseDPDTrackingHtml(html, trackingNumber);
  }

  private async directGet(url: URL, lookup: LookupBudget): Promise<string> {
    const result = await fetchBounded(url, {
      signal: lookup.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-CH,en;q=0.9',
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140 Safari/537.36',
      },
    }, {
      provider: 'DPD',
      timeoutMs: Math.min(this.timeoutMs, lookup.remainingMs()),
      maxBytes: MAX_BYTES,
      redirect: 'follow',
      allowHttpError: true,
      fetcher: this.fetcher,
    });
    // A refused page, Cloudflare's challenge or a block without its markers, needs the browser service.
    if (result.response.status === 401 || result.response.status === 403) throw new DPDChallengeError();
    const html = decodeText(result.bytes);
    if (!result.response.ok) throw new IndeterminateError('DPD', `DPD returned HTTP ${result.response.status}`);
    return html;
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new DPDTracker({
    fetcher: environment.fetcher,
    trawl: environment.trawl,
    recorder: environment.recorder,
    userAgent: environment.userAgent,
    // The German DPD app's service holds the group's Pickup shops, Swiss ones included.
    // Its session is the process's, which DPD Germany shares.
    shops: sharedDpdAppService(environment),
  });
  return {
    id: 'dpd',
    // The guest JSON protocol first; the Cloudflare-protected consignee page,
    // solved by the browser service when one is configured, second.
    steps: ['direct', 'page'],
    track: (input, context) => tracker.fetch(input.number, input.postcode ?? '', context),
    recognize: async (number, context) => ({ known: await tracker.recognizes(number, context) }),
  };
};
