
/**
 * AliExpress / Cainiao tracking.
 *
 * Cainiao's public shipment detail endpoint (`global.cainiao.com/global/
 * detail.json`) is the same keyless JSON the consumer tracking page reads. One
 * GET returns every requested `mailNo` as a module, so the adapter selects the
 * module whose identifier equals the number that was asked for and refuses
 * anything else: the endpoint happily echoes other shipments when the query is
 * malformed, and showing a stranger's parcel would be worse than an error.
 *
 * A module with no status, no history and no latest trace is genuinely unknown
 * only when `mailNoSource` is `EXTERNAL`; otherwise Cainiao is still waiting
 * for the seller and the parcel is simply pending.
 *
 * That feed holds AliExpress's parcels. Partners such as 4PX hand theirs to
 * Cainiao Express for home delivery in France under the same `DOFR…HD` and
 * `CNFR…HD` numbers, and only Cainiao Express's own tracker
 * (`track.cainiao.com/coe/trace/queryDetail`, same module shape) holds their
 * scans, once it has the parcel; the first feed may hold only a seller's record
 * of the number. Before that only the partner knows the number, so one neither
 * feed knows is inconclusive, not missing.
 */
import { lookupBudget, readerLanguage, recognizeFromLookup, type AdapterFactory, type LookupBudget, type TrackingContext } from '../../core/adapter/index.js';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/detect.js';
import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { validTrackingNumber } from '../../core/detection/valid.js';
import { ChallengeError, IndeterminateError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { plannedEvent, plannedEvents } from '../../core/result/planned.js';
import { HoldKind } from '../../core/runner/holds.js';
import { paused } from '../../core/runner/pause.js';
import { explicitOffsetTime, zonedTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { transportOf } from '../../core/transport/transportOf.js';
import type { Stage } from '../../core/status/index.js';
import { onReturnLeg, returnLegStage, standingReturn } from '../../core/status/returnLeg.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import {
  CAINIAO_ACTION_STATUS,
  CAINIAO_NOTICE_ACTIONS,
  CAINIAO_NOTICE_WORDINGS,
  CAINIAO_TEMPLATE_WORDINGS,
  CAINIAO_STATUS,
  cainiaoActionCode,
  cainiaoActionStage,
  cainiaoScanStage,
  cainiaoStageByStatus,
  relayedNotice,
  relayedReturn,
  relayedStatus,
} from './status.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';
import { chineseCountryCode } from '../linhan/countries.js';
import { CAINIAO_LANGUAGES, cainiaoWorded } from './language.js';
import { placedWording, placeName } from './place.js';

const PROVIDER = 'Cainiao';
const UPSTREAM = 'Cainiao tracking';
const DETAIL_URL = 'https://global.cainiao.com/global/detail.json';
const DETAIL_PAGE = 'https://global.cainiao.com/newDetail.htm';
const EXPRESS_URL = 'https://track.cainiao.com/coe/trace/queryDetail';
/** Cainiao Express's French home-delivery numbers, which partners' parcels carry too. */
const HOME_DELIVERY = /^(?:DO|CN)FR\d{13}HD$/;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_EVENTS_TO_RETURN = 100;
const BASE_HEADERS = {
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
};

function record(value: unknown): JsonObject {
  return isRecord(value) ? value : {};
}

/**
 * A reply's shape for a schema error: its top-level keys with their types, and
 * the short status texts it carries. Runs of digits, which could be a number,
 * are masked.
 */
function replyShape(value: unknown): string {
  if (!isRecord(value)) return Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  const fields = Object.entries(value).slice(0, 12).map(([key, field]) => {
    const type = Array.isArray(field) ? 'array' : field === null ? 'null' : typeof field;
    const text = /^(?:success|ret|code|status|error\w*|msg|message)$/i.test(key)
      ? [field].flat().filter((item) => typeof item !== 'object').map(String).join(' ').slice(0, 60) : '';
    return `${key}:${type}${text ? ` ${JSON.stringify(text.replace(/\w*\d{5,}\w*/g, '#'))}` : ''}`;
  });
  return `{${fields.join(', ')}}`;
}

function recordArray(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function comparableIdentifier(value: unknown): string {
  return text(value).toLocaleUpperCase('en-US').replace(/[^A-Z0-9]/g, '');
}

/**
 * The partner number Cainiao hands the parcel over with, when it publishes
 * one. `copyRealMailNo` is the machine-readable field; `realMailNo` is display
 * prose that sometimes wraps the same identifier in a sentence.
 */
/**
 * One of Cainiao's own numbers (`CNG`, `CNFR…HD`, `DOFR…HD`), which names no
 * partner: Cainiao gives its `CNG` number beside an Ecoscooting `CNPRT` reference.
 */
function cainiaoOwnNumber(number: string): boolean {
  const detected = detectCarrierMatch(number);
  return detected.confidence === 'high' && detected.carrier === 'aliexpress';
}

/** A delivery carrier's own order number, also where detection suggests AliExpress for it. */
const PLAIN_ORDER = /^\d{10}$/;

/**
 * The carrier Cainiao names to deliver a number that carrier issued, when Cainiao gives no partner
 * number: it follows a Blue Express order by its plain digits, names Blue Express, and leaves the
 * destination scans without the places Blue Express's tracker shows. Only a carrier that delivers
 * in the destination country, and only for a number in none of Cainiao's own formats nor in one a
 * rule claims with high confidence, which recognition already routes.
 */
function namedDeliverer(trackingModule: JsonObject, number: string, destination: string): string | undefined {
  const carrier = carrierIdFromName(text(record(trackingModule.destCpInfo).cpName).trim());
  const country = chineseCountryCode(destination);
  if (!carrier || carrier === 'aliexpress' || !country) return undefined;
  if (!(CARRIER_DEFINITIONS[carrier as keyof typeof CARRIER_DEFINITIONS]?.countries ?? []).includes(country)) return undefined;
  const detected = detectCarrierMatch(number);
  const cainiaoFormat = detected.candidates.includes('aliexpress') && !PLAIN_ORDER.test(number);
  return detected.confidence === 'high' || cainiaoFormat ? undefined : carrier;
}

function cainiaoHandoffNumber(trackingModule: JsonObject): string {
  const direct = normalizeTrackingNumber(text(trackingModule.copyRealMailNo));
  if (/^(?=.*\d)[A-Z0-9]{8,30}$/.test(direct)) {
    return direct;
  }
  const display = text(trackingModule.realMailNo);
  const match = /(?<![A-Z0-9])(?=[A-Z0-9]*\d)[A-Z0-9]{8,30}(?![A-Z0-9])/i.exec(display);
  return match?.[0].toUpperCase() ?? '';
}

/**
 * A scan's time: `timeStr` is the local wall clock and `timeZone` ("GMT+2")
 * its offset. `timeStr` alone is not UTC, and the epoch `time` field is not
 * the instant either: it reads `timeStr` as Beijing time even for European
 * scans, putting a morning "out for delivery" in the middle of the night
 * (checked 2026-09-22). Without a zone the text is kept, unless Cainiao
 * recorded the scan itself (`recordedInBeijing`).
 */
function scanTime(scan: JsonObject): string {
  const wall = text(scan.timeStr);
  const zone = /^(?:GMT|UTC)\s*(?:([+-])(\d{1,2})(?::?(\d{2}))?)?$/i.exec(text(scan.timeZone));
  if (!wall) return wall;
  if (!zone) {
    if (text(scan.timeZone).trim() || !recordedInBeijing(scan, wall)) return wall;
    return explicitOffsetTime(`${wall.replace(' ', 'T')}+08:00`)?.iso ?? wall;
  }
  const offset = zone[1] ? `${zone[1]}${zone[2]!.padStart(2, '0')}:${zone[3] ?? '00'}` : 'Z';
  return explicitOffsetTime(`${wall.replace(' ', 'T')}${offset}`)?.iso ?? wall;
}

/** The flight out of the departure country, which Cainiao can date by its day alone. */
const FLIGHT_CODES = new Set(['LH_HO_AIRLINE', 'LH_DEPART']);

// A label of UTC's own offset.
const UTC_LABEL = /^(?:GMT|UTC)\s*(?:[+-]?0{1,2}(?::?00)?)?$/i;

/**
 * The destinations whose delivering carrier's scans Cainiao can label "GMT+0" though their digits are
 * the local wall clock, with the clock of a scan that names no town. Into Spain and Italy some came,
 * read as labelled, after the read that returned them; into Canada the delivering carrier's own
 * tracker states them five hours later than the label does. Elsewhere the label stands: into Ukraine
 * the delivering carrier's tracker, and into Saudi Arabia a scan of the same step labelled with that
 * country's offset, state the labelled instant.
 */
const LOCAL_DIGITS: Readonly<Record<string, string>> = {
  CA: 'America/Toronto', ES: 'Europe/Madrid', GB: 'Europe/London', IT: 'Europe/Rome', PT: 'Europe/Lisbon',
};

/**
 * The delivering carrier's scan (`GTMS_…`) labelled "GMT+0" on the wall clock of its own town, else of
 * its country's main clock, where Cainiao's label is known to be wrong (`LOCAL_DIGITS`). In the Canary
 * Islands that clock is the label's own in winter, as the delivering carrier's tracker confirms. Null
 * for any other scan, whose label stands: customs scans come minutes before a clearance labelled with
 * the country's offset.
 */
function destinationClock(
  scan: JsonObject,
  country: string | null,
  town: string,
): { time: string; time_zone: string; time_zone_basis: 'destination' } | null {
  const main = country && Object.hasOwn(LOCAL_DIGITS, country) ? LOCAL_DIGITS[country] : undefined;
  if (!country || !main || !UTC_LABEL.test(text(scan.timeZone).trim()) || !cainiaoActionCode(scan.actionCode).startsWith('GTMS_')) return null;
  const place = town ? locatePlace(town, { countries: [country] }) : null;
  const zone = (place?.country === country ? placeTimeZone(place) : null) ?? main;
  const placed = zonedTime(text(scan.timeStr).trim(), 'yyyy-MM-dd HH:mm:ss', zone);
  return placed ? { time: placed.iso, time_zone: zone, time_zone_basis: 'destination' } : null;
}

/** A `timeStr`'s digits as milliseconds, to compare two scans' clocks; NaN for anything else. */
function wallClock(wall: string): number {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(wall) ? Date.parse(`${wall.replace(' ', 'T')}Z`) : Number.NaN;
}

// A label of Beijing's offset.
const BEIJING_LABEL = /^(?:GMT|UTC)\s*\+0?8(?::?00)?$/i;
/** How far apart two actions of one step are stamped. */
const ONE_STEP_MS = 5_000;
// The labels of central Europe's summer and winter offsets.
const SUMMER_LABEL = /^(?:GMT|UTC)\s*\+0?2(?::?00)?$/i;
const WINTER_LABEL = /^(?:GMT|UTC)\s*\+0?1(?::?00)?$/i;
// A label of the Americas' offsets.
const AMERICAN_LABEL = /^(?:GMT|UTC)\s*-\d/i;

/**
 * Cainiao can file one step of the delivering carrier under two actions, the same second or seconds
 * apart, and label the clock of one of them Beijing's: into Spain, an arrival at the sorting centre
 * "GMT+8" and the acceptance "GMT+1", both at one second. Such a scan takes the other's label, seven
 * hours later than its own. Into Switzerland, customs' scans keep summer's "GMT+2" in winter beside the
 * delivering carrier's "GMT+1" of the same second, and take that. Into Canada, the flight out of China
 * came labelled "GMT-5", read so half a day after the read that returned it: it leaves the airport it was
 * handed to the airline at, so it takes that scan's "GMT+8", unless the parcel landed in between. The
 * landing's own label holds, so the two are compared as instants: a landing whose local digits read
 * earlier than the departure's still comes half a day after it.
 */
function onSharedClock(scan: JsonObject, scans: readonly JsonObject[]): JsonObject {
  const code = cainiaoActionCode(scan.actionCode);
  const label = text(scan.timeZone).trim();
  const clock = wallClock(text(scan.timeStr).trim());
  if (code.startsWith('CC_') && SUMMER_LABEL.test(label)) {
    const twin = scans.find((other) => cainiaoActionCode(other.actionCode).startsWith('GTMS_')
      && WINTER_LABEL.test(text(other.timeZone).trim()) && wallClock(text(other.timeStr).trim()) === clock);
    return twin ? { ...scan, timeZone: twin.timeZone } : scan;
  }
  if (code === 'LH_DEPART' && AMERICAN_LABEL.test(label)) {
    const handover = scans.filter((other) => cainiaoActionCode(other.actionCode) === 'LH_HO_AIRLINE' && wallClock(text(other.timeStr).trim()) <= clock)
      .reduce<JsonObject | null>((last, other) => (last && wallClock(text(last.timeStr).trim()) >= wallClock(text(other.timeStr).trim()) ? last : other), null);
    if (!handover || !BEIJING_LABEL.test(text(handover.timeZone).trim())) return scan;
    const departed = { ...scan, timeZone: handover.timeZone };
    const [handed, left] = [Date.parse(scanTime(handover)), Date.parse(scanTime(departed))];
    const landed = scans.some((other) => {
      const at = cainiaoActionCode(other.actionCode) === 'LH_ARRIVE' ? Date.parse(scanTime(other)) : Number.NaN;
      return at > handed && at <= left;
    });
    return landed ? scan : departed;
  }
  if (!code.startsWith('GTMS_') || !BEIJING_LABEL.test(label)) return scan;
  const labels = new Set(scans.filter((other) => Math.abs(wallClock(text(other.timeStr).trim()) - clock) <= ONE_STEP_MS)
    .map((other) => text(other.timeZone).trim()).filter((label) => label && !BEIJING_LABEL.test(label)));
  return labels.size === 1 ? { ...scan, timeZone: [...labels][0]! } : scan;
}

// The scans of the pickup point itself, its check-in and the recipient's collection.
const SHOP_ACTIONS = new Set(['GSTA_INBOUND', 'GSTA_SIGN']);
const HOUR_MS = 3_600_000;

/**
 * A Portuguese pickup point can stamp its own scans on Spain's clock, an hour ahead, under the "GMT+0" of the courier's
 * beside them, so that both came after the read that returned them. Such a scan goes back that hour, as Ecoscooting's own
 * tracker's does. A point on the right clock is told by a scan of the courier's within the hour before its check-in, and
 * the collection follows the check-in. In summer time neither has been seen, so those stay as labelled.
 */
function onPointClock(scan: JsonObject, scans: readonly JsonObject[], country: string | null): JsonObject {
  if (country !== 'PT' || !SHOP_ACTIONS.has(cainiaoActionCode(scan.actionCode)) || !UTC_LABEL.test(text(scan.timeZone).trim())) return scan;
  const at = (other: JsonObject): number => wallClock(text(other.timeStr).trim());
  const free = (own: number): boolean => !scans.some((other) => cainiaoActionCode(other.actionCode).startsWith('GTMS_')
    && UTC_LABEL.test(text(other.timeZone).trim()) && at(other) > own - HOUR_MS && at(other) <= own);
  const checkedIn = Math.max(...scans.filter((other) => cainiaoActionCode(other.actionCode) === 'GSTA_INBOUND').map(at).filter((time) => time <= at(scan)));
  return Number.isFinite(checkedIn) && free(checkedIn) && free(at(scan))
    ? { ...scan, timeStr: new Date(at(scan) - HOUR_MS).toISOString().slice(0, 19).replace('T', ' ') } : scan;
}

/**
 * The day of a flight out ("Leaving from departure country/region", "Departed
 * from departure country/region") Cainiao puts at midnight on its day,
 * sometimes before export customs has cleared: a planned day, not a scan time.
 */
function flightDay(scan: JsonObject): string | undefined {
  return FLIGHT_CODES.has(cainiaoActionCode(scan.actionCode))
    ? /^(\d{4}-\d{2}-\d{2}) 00:00:00$/.exec(text(scan.timeStr).trim())?.[1] : undefined;
}

/** A scan's clock, or a flight's day alone. `town` is the one the scan names, if any. */
function scanClock(scan: JsonObject, destinationCountry: string | null, town: string): { time: string } | { local_time: string } {
  const day = flightDay(scan);
  return day ? { local_time: day } : destinationClock(scan, destinationCountry, town) ?? { time: scanTime(scan) };
}

/** The carriers a module names, which a bracket can name too without being a place. */
function carrierNames(trackingModule: JsonObject, scans: readonly JsonObject[]): Set<string> {
  const named = [trackingModule.destCpInfo, ...[trackingModule.latestTrace, trackingModule.globalCombinedLogisticsTraceDTO, ...scans]
    .map((scan) => record(scan).currentStatusCpInfo)];
  return new Set(named.map((info) => text(record(info).cpName).trim().toLocaleLowerCase('en-US')).filter(Boolean));
}

/**
 * Cainiao's standard wording, or the scan's own where the standard one is the
 * placeholder Cainiao gives some steps, its transit sorting centers' scans and
 * its last-mile forecast among them: "Carrier update" says nothing their own
 * wording does not. A failed round whose standard sentence gives no reason takes
 * the one its own wording gives.
 */
function scanWording(scan: JsonObject): string {
  const standard = text(scan.standerdDesc);
  const own = text(scan.desc);
  const reason = FAILED_ROUND.test(standard) ? ROUND_REASON.exec(own) : null;
  if (reason) return `${standard}: ${(reason[1] ?? reason[2]!).trim()}`;
  return (/^carrier update$/i.test(standard) && own) || standard || own;
}

// A failed round's standard sentence with no reason, and the scan's own wording that gives it: the last-mile
// gateway's "Your shipment delivery attempt failed [Recipient not at home]", or the courier's note alone, "<No doorbell>".
const FAILED_ROUND = /^(?:\[[^[\]]*\]\s*)?(?:Delivery Failed|Delivery attempt unsuccessful)$/i;
const ROUND_REASON = /^(?:Your shipment delivery attempt failed \[([^[\]]{2,200})\]|<([^<>]{2,200})>)$/i;

/**
 * A scan's wording as shown: a notice Cainiao words only by the placeholder takes the
 * wording Cainiao gives the same notice elsewhere ("Last-mile delivery forecast"), and a step
 * the reply words by an unfilled template key and a value takes Cainiao's wording for that step.
 */
function shownWording(scan: JsonObject): string {
  const wording = scanWording(scan).replace(SITE_DATA, '');
  const code = cainiaoActionCode(scan.actionCode);
  if (TEMPLATE_KEY.test(wording)) return CAINIAO_TEMPLATE_WORDINGS.get(code) ?? wording;
  return (/^carrier update$/i.test(wording) && CAINIAO_NOTICE_WORDINGS.get(code)) || wording;
}

// A camel-case template key the reply left unfilled, then its value: "trackingDescriptionMailno:…".
const TEMPLATE_KEY = /^[a-z]+(?:[A-Z][a-z0-9]*)+:/;
// The site's record a delivering carrier leaves after its words, with a phone number:
// 'Out for delivery. [{"city":"…","siteCode":"…"}] +966 …'.
const SITE_DATA = /\s*\[\{"[^\]]*\}\].*$/su;

/**
 * Whether a row is an answer between Cainiao's own systems, "Operate success" or the parcel's main code, under a
 * `_CALLBACK` action: it tells no step, and the real scans of the same leg stand beside it.
 */
function systemAnswer(scan: JsonObject): boolean {
  return cainiaoActionCode(scan.actionCode).endsWith('_CALLBACK') && /^(?:operate success|preMainCode:\S*)$/i.test(scanWording(scan).trim());
}

const BEIJING_OFFSET_MS = 8 * 3_600_000;

/**
 * Whether a zone-less scan is Cainiao's own record on the Beijing clock. Its
 * notices (`LAST_MILE_ASN_NOTIFY`) come from no facility, so
 * they carry no `timeZone`, and their epoch keeps milliseconds that `timeStr`
 * cannot hold: the epoch is then the recorded instant and `timeStr` its
 * Beijing rendering, not the other way round. A whole-second epoch could be
 * read from the text, so it proves nothing.
 */
function recordedInBeijing(scan: JsonObject, wall: string): boolean {
  const epoch = scan.time;
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch % 1000 === 0) return false;
  const beijing = new Date(epoch + BEIJING_OFFSET_MS);
  return Number.isFinite(beijing.getTime()) && beijing.toISOString().slice(0, 19).replace('T', ' ') === wall;
}

// Epoch milliseconds from 2001 to 2286, as an estimate's bounds are written.
const EPOCH_MS = /^\d{13}$/;

/** The day of one of the estimate's bounds, or null for anything but epoch milliseconds. */
function etaDay(value: unknown): string | null {
  const millis = typeof value === 'number' ? value : typeof value === 'string' && EPOCH_MS.test(value.trim()) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(millis) || millis < 1e12 || millis >= 1e13) return null;
  return new Date(millis).toISOString().slice(0, 10);
}

/** A module with nothing but an externally issued id: no status, scan or latest trace. */
function emptyExternalRecord(module: JsonObject): boolean {
  const empty = Object.keys(module).every((key) => key === 'mailNo' || key === 'mailNoSource'
    || (key === 'detailList' && Array.isArray(module.detailList) && module.detailList.length === 0));
  return empty && text(module.mailNoSource).toLocaleUpperCase('en-US') === 'EXTERNAL';
}

/** The module of a `detail.json` payload for the number asked; any other shipment is refused. */
function trackingModuleOf(value: unknown, trackingNumber: string): JsonObject {
  const payload = record(value);
  const rawModules = Array.isArray(payload.module)
    ? payload.module
    : Array.isArray(payload.data) ? payload.data : null;
  if (!rawModules) throw new SchemaError(PROVIDER, `Cainiao returned an invalid tracking response: ${replyShape(value)}`);
  const modules = recordArray(rawModules);
  if (modules.length !== rawModules.length) {
    throw new SchemaError(PROVIDER, 'Cainiao returned an invalid shipment entry');
  }
  if (modules.length === 0) throw new SchemaError(PROVIDER, 'Cainiao did not return a shipment entry');
  const requested = comparableIdentifier(trackingNumber);
  const identified = modules.filter((module) => comparableIdentifier(module.mailNo));
  if (identified.length === 0) throw new SchemaError(PROVIDER, 'Cainiao did not return a shipment identifier');
  const trackingModule = identified.find(
    (module) => comparableIdentifier(module.mailNo) === requested,
  );
  if (!trackingModule) {
    // Cainiao can answer a number it holds nothing for with an empty record under another id: that says only
    // that it has no shipment for the one asked. A record that holds anything is a stranger's parcel.
    if (identified.every(emptyExternalRecord)) {
      throw new IndeterminateError(PROVIDER, 'Cainiao has no record of the shipment yet', { reason: 'portal_not_found' });
    }
    throw new SchemaError(PROVIDER, 'Cainiao returned a different shipment');
  }
  return trackingModule;
}

/**
 * The carriers a `detail.json` payload names for the number asked, in lower
 * case: the destination carrier and each scan's carrier.
 */
export function cainiaoCarrierNames(value: unknown, trackingNumber: string): ReadonlySet<string> {
  const trackingModule = trackingModuleOf(value, trackingNumber);
  return carrierNames(trackingModule, recordArray(trackingModule.detailList));
}

// Scans at the departure hub, and those that show the parcel left it.
const EXPORT_ACTIONS = new Set(['LH_HO_IN_SUCCESS', 'CC_EX_START', 'CC_EX_SUCCESS', 'LH_HO_AIRLINE']);
const LEFT_ACTIONS = new Set(['LH_DEPART', 'LH_ARRIVE', 'CC_HO_IN_SUCCESS']);
// The way back to the seller and a cancelled order: the recipient expects the parcel no more.
const ENDED_ACTIONS = /^RT_|^(?:LAST_MILE_EXCEPTION_RETURN_CALLBACK|PICKUP_ORDER_CLOSED_NOTIFY|SORTING_CENTER_ORDER_CANCEL_SUCCESS_CALLBACK)$/;

/** Projects one `detail.json` payload. Pure: the offline tests target this. */
export function parseCainiaoTrackingResponse(value: unknown, trackingNumber: string): CarrierResult {
  const trackingModule = trackingModuleOf(value, trackingNumber);
  const requested = comparableIdentifier(trackingNumber);
  const rawStatus = text(trackingModule.status);
  const newest = record(trackingModule.latestTrace ?? trackingModule.globalCombinedLogisticsTraceDTO);
  const rawDetails = trackingModule.detailList;
  if (rawDetails !== undefined && !Array.isArray(rawDetails)) {
    throw new SchemaError(PROVIDER, 'Cainiao returned invalid tracking history');
  }
  const scans = recordArray(rawDetails);
  // Cainiao can follow the country with the recipient's town, "France,Town".
  const [destinationName = '', ...town] = text(trackingModule.destCountry).split(',').map((part) => part.trim().slice(0, 80));
  const destination = destinationName;
  const destinationCountry = chineseCountryCode(destination);
  const onClock = (scan: JsonObject): JsonObject => onPointClock(onSharedClock(scan, scans), scans, destinationCountry);
  const recorded = scans.map(onClock);
  if (Array.isArray(rawDetails) && recorded.length !== rawDetails.length) {
    throw new SchemaError(PROVIDER, 'Cainiao returned an invalid tracking event');
  }
  const told = recorded.filter((scan) => !systemAnswer(scan));
  const details = told.length > 0 ? told : recorded;
  const latest = systemAnswer(newest) && told.length > 0 ? told[0]! : onClock(newest);
  if (Array.isArray(rawDetails)
    && !rawStatus
    && details.length === 0
    && Object.keys(latest).length === 0) {
    // Only an externally issued number can be positively unknown here; an
    // internal one is a shipment the seller has not handed over yet.
    if (text(trackingModule.mailNoSource).toLocaleUpperCase('en-US') === 'EXTERNAL') {
      throw new NotFoundError(PROVIDER);
    }
  }
  // A token the map does not know reads as moving only once Cainiao has a
  // scan; before one it states nothing.
  const scanned = details.length > 0 || Object.keys(latest).length > 0;
  // On the line into Brazil Cainiao copies Correios' receipt at its international centre twice at the same
  // second, as the local carrier's acceptance and as an import clearance start, even when Correios cleared the
  // parcel hours before: that start is the receipt, not customs, and moves nothing of its own.
  const acceptedAt = new Set(details.filter((scan) => cainiaoActionCode(scan.actionCode) === 'GTMS_ACCEPT').map((scan) => text(scan.timeStr)));
  // The destination can open its import clearance while the parcel still waits at the departure hub, its entry filed
  // before the export clearance or the flight. On a line with export scans, a start before any departure moves nothing.
  const codes = details.map((scan) => cainiaoActionCode(scan.actionCode));
  const exportLine = codes.some((code) => EXPORT_ACTIONS.has(code));
  const filedAt = new Set(details.filter((_scan, index) => exportLine && codes[index] === 'CC_IM_START'
    && !codes.slice(index + 1).some((code) => LEFT_ACTIONS.has(code))).map((scan) => text(scan.timeStr)));
  const ownStage = (scan: Record<string, unknown>): Stage | undefined => cainiaoScanStage(cainiaoActionCode(scan.actionCode), scanWording(scan));
  // After a return operation of Russian Post, which Cainiao relays in its words, the scans are the parcel's way back to its
  // sender, as Russian Post's own tracker tells them: the hand-over at its end is the parcel returned, whoever it names.
  const returned = standingReturn(details, (scan) => relayedReturn(cainiaoActionCode(scan.actionCode), scanWording(scan)));
  const wayBack = new Set<Record<string, unknown>>(returned >= 0 ? [latest, ...details.slice(0, returned)] : []);
  const stageOf = (scan: Record<string, unknown>): Stage | undefined => {
    const stage = ownStage(scan);
    return stage && wayBack.has(scan) ? returnLegStage(stage) : stage;
  };
  const movesNothing = (scan: Record<string, unknown>): boolean => CAINIAO_NOTICE_ACTIONS.has(cainiaoActionCode(scan.actionCode))
    || relayedNotice(cainiaoActionCode(scan.actionCode), scanWording(scan))
    || (cainiaoActionCode(scan.actionCode) === 'CC_IM_START' && Boolean(text(scan.timeStr))
      && (acceptedAt.has(text(scan.timeStr)) || filedAt.has(text(scan.timeStr))));
  // A notice moves nothing: the parcel stands at its newest scan that has a stage,
  // while the notice stays the newest update.
  const standing = movesNothing(latest)
    ? details.find((event) => !movesNothing(event) && stageOf(event)) ?? latest
    : latest;
  const standingAction = cainiaoActionCode(standing.actionCode);
  // A notice worded only by the placeholder says nothing: the headline stays its standing scan's.
  const headline = standing !== latest && /^carrier update$/i.test(scanWording(latest)) ? standing : latest;
  // A scan relayed in Russian Post's words has a stage by its words alone, and one on the way back by that way.
  const relayed = cainiaoActionStage(standingAction) && !wayBack.has(standing) ? undefined : stageOf(standing);
  const status = standingAction
    ? (relayed ? relayedStatus(relayed) : CAINIAO_ACTION_STATUS.get(standingAction) ?? 'unknown')
    : (CAINIAO_STATUS.get(rawStatus)
      ?? (rawStatus ? (scanned ? 'in_transit' : 'unknown') : details.length === 0 ? 'pending' : 'unknown'));
  const currentStage = stageOf(standing) ?? cainiaoStageByStatus()[status];
  const carriers = carrierNames(trackingModule, details);
  const receiver = text(trackingModule.receiverName).trim().slice(0, 160);
  const address = text(trackingModule.receiverAddress).trim().slice(0, 300) || town.filter(Boolean).join(', ');
  // Cainiao Express's tracker states a town or a country code in `location`; the first feed, in its wording.
  const townOf = (scan: JsonObject): string => placedWording(shownWording(scan), carriers).location || placeName(text(scan.location), carriers);
  const rows = details.slice(0, MAX_EVENTS_TO_RETURN).map((event): CarrierEvent => {
    const code = cainiaoActionCode(event.actionCode);
    const stage = stageOf(event);
    const placed = placedWording(shownWording(event), carriers);
    return {
      ...scanClock(event, destinationCountry, townOf(event)),
      location: townOf(event),
      description: placed.description,
      ...(placed.original ? { original_description: placed.original } : {}),
      // The code keys the app's review of a scan the map does not stage.
      ...(/^[A-Z0-9_]{1,64}$/.test(code) ? { provider_code: code } : {}),
      ...(stage ? { stage } : {}),
      // Cainiao's return codes name the way back whatever their words say ("Local Sorting Center inbound/Local").
      ...(stage === 'exception' && code.startsWith('RT_') ? { return_state: 'under_way' as const } : {}),
    };
  });
  // A row that moves nothing has no stage of its own, so it adds no step: the parcel stays at the scan before it.
  rows.forEach((event, index) => {
    const own = ownStage(details[index]!);
    if (movesNothing(details[index]!)) Object.assign(event, { stage: 'pending', stage_source: 'none' });
    else if (index === returned || (index < returned && own && onReturnLeg(own).return_state)) event.return_state = 'under_way';
  });
  // A flight dated by its day that the answer lists before a timed scan at the departure hub, export clearance among
  // them, is the flight the line booked, not the departure: the parcel was still at the hub. It is a planned step.
  const booked = rows.map((_event, index) => Boolean(flightDay(details[index]!)) && details.slice(0, index)
    .some((later) => EXPORT_ACTIONS.has(cainiaoActionCode(later.actionCode)) && !flightDay(later) && Boolean(text(later.timeStr).trim())));
  const events = rows.filter((_event, index) => !booked[index]);
  const planned = plannedEvents(rows.filter((_event, index) => booked[index]).map(plannedEvent));
  // The estimate's bounds, epoch milliseconds as a number or as digits; a window
  // with one bound is that day.
  const eta = record(trackingModule.globalEtaInfo);
  const service = text(trackingModule.mailType).trim().slice(0, 80);
  const completed = status === 'delivered' || returned >= 0 || currentStage === 'returned' || ENDED_ACTIONS.test(standingAction);
  const expectedFrom = etaDay(eta.deliveryMinTime);
  const expected = etaDay(eta.deliveryMaxTime) ?? expectedFrom;
  const handoff = cainiaoHandoffNumber(trackingModule);
  const partner = handoff && comparableIdentifier(handoff) !== requested && !cainiaoOwnNumber(handoff) ? handoff : '';
  const deliverer = partner ? undefined : namedDeliverer(trackingModule, trackingNumber, destination);
  const standingClock = scanClock(standing, destinationCountry, townOf(standing));
  const deliveredAt = status === 'delivered' ? ('time' in standingClock ? standingClock.time : scanTime(standing)) || null : null;
  const latestClock = scanClock(latest, destinationCountry, townOf(latest));
  return {
    status,
    ...(currentStage ? { current_stage: currentStage } : {}),
    // Before any scan, Cainiao words its order token in `statusDesc` ("Awaiting seller dispatch").
    last_status_text: placedWording(shownWording(headline), carriers).description || text(trackingModule.statusDesc) || rawStatus,
    last_update: 'time' in latestClock ? latestClock.time || null : null,
    ...('local_time' in latestClock ? { last_update_local: latestClock.local_time } : {}),
    expected_delivery: completed ? null : expected,
    ...(completed || expectedFrom == null || expectedFrom === expected
      ? {}
      : { expected_delivery_from: expectedFrom }),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(partner ? { delivery_tracking_number: partner } : {}),
    ...(deliverer ? { delivery_carrier: deliverer } : {}),
    ...(destinationCountry ? { destination_country: destinationCountry } : {}),
    ...(destination ? { destination_country_name: destination } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    // The tag Cainiao's page puts on some parcels, "Economy", whose scans can end once the destination's carrier has them.
    ...(service ? { service_name: service } : {}),
    ...(planned.length ? { planned_events: planned } : {}),
    events,
  };
}

/**
 * Alibaba's slider page, which Cainiao serves with a 200 in place of the JSON
 * once it suspects a robot.
 */
function sliderPage(body: string): boolean {
  return /^\s*</.test(body) && /rgv587_flag|<punish-component\b|\/_____tmd_____\//.test(body);
}

const REDIRECTS = [301, 302, 303, 307, 308];
/** Alibaba's slider and its punish page, as the address a redirect points to. */
const SLIDER_TARGET = /\/_____tmd_____\/|\/punish\b|x5sec/i;

/**
 * Cainiao answers some reads with a redirect in place of the JSON, in spells of a few minutes that end on
 * their own, however few reads go out. One to Alibaba's slider is its check served another way: a challenge,
 * with no pause, which would cost more reads that load than it spares. Any other names its target's host and
 * path, without the query, so a later look can tell where it leads.
 */
function redirected(status: number, location: string | null, url: string): Error {
  let target: URL | null = null;
  try { target = location ? new URL(location, url) : null; } catch { /* an unreadable address */ }
  if (target && SLIDER_TARGET.test(`${target.pathname}${target.search}`)) {
    return new ChallengeError(PROVIDER, 'Cainiao redirected the read to its slider');
  }
  return new TransportError(UPSTREAM, `${UPSTREAM} redirected the read (HTTP ${status}) to ${target ? `${target.host}${target.pathname}` : 'no readable address'}`);
}

/**
 * How long after a slider page no read is sent to the host that served it. The first read after the
 * pause pauses them again if it meets the slider too.
 */
export const SLIDER_PAUSE_MS = 15 * 60_000;

/**
 * How many reads one transport sends a host in any `CAINIAO_WINDOW_MS`. The seventh read an address sends
 * within a minute can bring Cainiao's slider, for an hour. The window is ten seconds longer than that minute:
 * a seventh read goes out as the first leaves the window, and still reaches Cainiao over a minute after it. A
 * read past the cap waits for its turn when the lookup's time allows; otherwise it fails as our own pacing,
 * with the wait, and sends nothing.
 */
export const CAINIAO_READS = 6;
export const CAINIAO_WINDOW_MS = 70_000;
/** The time a read that waited for its turn keeps for the read itself. */
const READ_RESERVE_MS = 3_000;
/**
 * How long the process before this one can go on reading after this one took up its pacing, while a deploy hands over.
 * Neither learns of the other's reads from then on, and each may send a whole window's, so this one sends none until
 * the last read of the other has left the window.
 */
export const HANDOVER_MS = 50_000;
/** How long after a read its pacing is kept, so that a process started later still knows that one before it was reading. */
const PACE_KEPT_MS = 15 * 60_000;

/**
 * One transport's pacing with one of Cainiao's hosts: until when it sends no read after a slider
 * page, and when it sent, or will send, its reads of the last window, oldest first. Cainiao judges
 * an address on each host, so every tracker in the process that sends through the same fetcher
 * shares this: recognition, and iMile's reads of Cainiao's leg. A restart forgets it unless the host
 * keeps adapters' holds (`keepAdapterHolds`): Cainiao counts the reads from before a restart with those after it.
 */
interface CainiaoPace { until: number; sent: number[]; /** Until when nothing is sent, after a handover. */ quiet?: number; left?: CainiaoPace }
const paces = new WeakMap<object, Map<string, CainiaoPace>>();
const GLOBAL_FETCH = {};
/** Each host's pacing as the process before this one left it, for every transport. */
const leftPaces = new Map<string, CainiaoPace>();
const paceHolds = new HoldKind('cainiao-pace', (host, until, value) => {
  const { pause, sent } = value as { pause: unknown; sent: unknown };
  const now = Date.now();
  leftPaces.set(host, {
    until: typeof pause === 'number' ? Math.min(pause, until, now + SLIDER_PAUSE_MS) : 0,
    sent: Array.isArray(sent) ? sent.filter((at): at is number => typeof at === 'number' && at > now - CAINIAO_WINDOW_MS && at <= now).slice(-CAINIAO_READS) : [],
    quiet: now + HANDOVER_MS + CAINIAO_WINDOW_MS,
  });
});

/**
 * Saves the pacing for the process after this one, past the pause and the window (`PACE_KEPT_MS`). Only a read Cainiao
 * answered saves it: a host can ask the adapter through a transport that sends nothing, to learn whether it takes a
 * number, and that transport's empty pacing must not replace a running pause.
 */
function keepPace(host: string, pace: CainiaoPace): void {
  paceHolds.save(host, Math.max(pace.until, (pace.sent.at(-1) ?? 0) + PACE_KEPT_MS), { pause: pace.until, sent: [...pace.sent] });
}

function cainiaoPace(fetcher: typeof fetch | undefined, host: string): CainiaoPace {
  const key = transportOf(fetcher) ?? GLOBAL_FETCH;
  let hosts = paces.get(key);
  if (!hosts) paces.set(key, hosts = new Map<string, CainiaoPace>());
  let pace = hosts.get(host);
  if (!pace) hosts.set(host, pace = { until: 0, sent: [] });
  const left = leftPaces.get(host);
  if (left && pace.left !== left) {
    pace.left = left;
    pace.until = Math.max(pace.until, left.until);
    pace.quiet = left.quiet;
    pace.sent = [...left.sent, ...pace.sent].sort((a, b) => a - b);
  }
  return pace;
}

/** When the next read may go out: now, once a handover is over, or once the oldest of the window's last reads leaves it. */
function nextTurn(pace: CainiaoPace, now: number): number {
  while (pace.sent.length && pace.sent[0]! <= now - CAINIAO_WINDOW_MS) pace.sent.shift();
  const turn = pace.sent.length < CAINIAO_READS ? now : pace.sent[pace.sent.length - CAINIAO_READS]! + CAINIAO_WINDOW_MS;
  return Math.max(turn, pace.quiet ?? 0);
}

/** During a pause a read is refused as our own pacing, with the wait, and sends nothing. */
function sliderPause(pace: CainiaoPace): RateLimitedError | undefined {
  const waitMs = pace.until - Date.now();
  return waitMs > 0 ? new RateLimitedError(PROVIDER, waitMs, 'Cainiao showed its slider page to a recent read; no read until the pause ends',
    { reason: 'self_paced' }) : undefined;
}

function windowFull(waitMs: number): RateLimitedError {
  return new RateLimitedError(PROVIDER, waitMs, 'Cainiao was read as often as its window allows; no read until a turn frees up',
    { reason: 'self_paced' });
}

export class CainiaoTracker {
  private readonly fetcher: typeof fetch | undefined;
  private readonly timeoutMs: number;
  private readonly userAgent: string;

  constructor(options: { fetcher?: typeof fetch; timeoutMs?: number; userAgent?: string } = {}) {
    this.fetcher = options.fetcher;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.userAgent = userAgentOf(options.userAgent);
  }

  async fetch(trackingNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const budget = lookupBudget(context, this.timeoutMs);
    const homeDelivery = HOME_DELIVERY.test(comparableIdentifier(trackingNumber));
    // AliExpress's feed can hold a seller's record of a home-delivery number, awaiting dispatch,
    // while Cainiao Express has scanned, even delivered, the parcel: its answer without a scan
    // asks Cainiao Express too, and stands only when that has no scan either.
    let unscanned: CarrierResult | undefined;
    try {
      const result = parseCainiaoTrackingResponse(await this.feed(trackingNumber, budget), trackingNumber);
      if (!homeDelivery || (result.events?.length ?? 0) > 0) return result;
      unscanned = result;
    } catch (error) {
      if (!(error instanceof NotFoundError) || !homeDelivery) throw error;
    }
    try {
      const express = await this.read(`${EXPRESS_URL}?${new URLSearchParams({ mailNos: trackingNumber, lang: 'en-US', language: 'en-US' })}`,
        'https://track.cainiao.com/orderTrack', trackingNumber, budget);
      return unscanned && (express.events?.length ?? 0) === 0 ? unscanned : express;
    } catch (error) {
      // The first feed's answer stands when the second cannot add to it, unless the caller gave up.
      if (unscanned && !context.signal?.aborted) return unscanned;
      if (!(error instanceof NotFoundError)) throw error;
      throw new IndeterminateError(PROVIDER, 'Cainiao has no record of the shipment yet', { reason: 'portal_not_found' });
    }
  }

  /**
   * The global feed's `detail.json` reply for a number, unparsed, for a
   * carrier that reads Cainiao's leg of its own parcels.
   */
  async detail(trackingNumber: string, context: TrackingContext = {}): Promise<unknown> {
    return this.feed(trackingNumber, lookupBudget(context, this.timeoutMs));
  }

  private async feed(trackingNumber: string, budget: LookupBudget): Promise<unknown> {
    // The feed refuses a request another site refers ("uri is null or empty").
    return this.ask(`${DETAIL_URL}?${new URLSearchParams({ mailNos: trackingNumber, lang: 'en-US' })}`, DETAIL_PAGE, budget);
  }

  private async read(url: string, referer: string, trackingNumber: string, budget: LookupBudget): Promise<CarrierResult> {
    return parseCainiaoTrackingResponse(await this.ask(url, referer, budget), trackingNumber);
  }

  /** One read within its host's pace: its JSON. */
  private async ask(url: string, referer: string, budget: LookupBudget): Promise<unknown> {
    const { host } = new URL(url);
    const pace = cainiaoPace(this.fetcher, host);
    const pause = sliderPause(pace);
    if (pause) throw pause;
    const now = Date.now();
    const turn = nextTurn(pace, now);
    if (turn > now && turn - now > budget.remainingMs() - READ_RESERVE_MS) throw windowFull(turn - now);
    pace.sent.push(turn);
    if (turn > now) {
      // A wait the lookup's end cuts short leaves the pacing as the answer; the turn stays taken.
      if (!await paused(turn - now, budget.signal)) throw windowFull(Math.max(1, turn - Date.now()));
      const since = sliderPause(pace);
      if (since) throw since;
    }
    const answered: typeof fetch = async (input, init) => {
      const response = await (this.fetcher ?? fetch)(input, init);
      keepPace(host, pace);
      return response;
    };
    const { bytes, response } = await fetchBounded(
      url,
      { signal: budget.signal, headers: { ...BASE_HEADERS, 'User-Agent': this.userAgent, Referer: referer } },
      { provider: UPSTREAM, timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()), fetcher: answered,
        redirect: 'manual', allowHttpStatuses: REDIRECTS },
    );
    if (REDIRECTS.includes(response.status)) throw redirected(response.status, response.headers.get('location'), url);
    if (sliderPage(decodeText(bytes))) {
      pace.until = Math.max(pace.until, Date.now() + SLIDER_PAUSE_MS);
      keepPace(host, pace);
      throw new ChallengeError(PROVIDER);
    }
    return parseJsonBytes(bytes, UPSTREAM);
  }
}

/** Kept for the host's legacy dispatch chain until it is deleted. */
export async function fetchCainiao(trackingNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
  return new CainiaoTracker().fetch(trackingNumber, context);
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CainiaoTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'aliexpress',
    // Keyless GETs, a second only for a home-delivery number the first does not know or has not seen scanned.
    steps: ['direct'],
    // Asked in English, which the map reads; each scan is worded for the reader from Cainiao's own sentences (`cainiaoWorded`).
    track: async (input, context) => cainiaoWorded(await tracker.fetch(input.number, context), readerLanguage(input, CAINIAO_LANGUAGES) ?? 'en'),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => validTrackingNumber(number)),
  };
};
