
/**
 * Ship24 (ship24.com), a universal aggregator and the first discovery
 * provider.
 *
 * Two tiers: `direct` is one signed anonymous JSON POST per lookup (see
 * http.ts), `browser` loads the public tracking page in a local Chromium
 * session and reads the same API response from it. The browser tier only runs
 * when a Chromium is configured and the direct tier failed for a reason a
 * browser can repair: a rate limit or a server outage is reported as it is, so
 * the router's backoff is not amplified into a second request, and a number
 * the aggregator does not know stays unknown to the page that asks the same
 * API.
 */
import { DateTime } from 'luxon';
import type { AdapterFactory } from '../../core/adapter/index.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { carrierDefinition } from '../../core/catalog/index.js';
import { IndeterminateError, NoHistoryError, NotFoundError, SchemaError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { scrapeUniversalPage, type UniversalBrowserOptions } from '../../core/transport/browser.js';
import {
  canadaProvinceTimeZone, countryCode, countryTimeZone, EXPLICIT_OFFSET_PATTERN, firstOccurrence, regionHasTown, sharedClockZone,
  timeZoneCountry, usStateTimeZone, usZipState,
} from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { argentinaInwardZone, ARGENTINE_OFFICE } from '../../carriers/correo-argentino/clock.js';
import { correosOriginZone } from '../../carriers/correos-spain/clock.js';
import { seventeenFeiaCopyZone } from '../../carriers/17feia/clock.js';
import { cttSiteZone, portugalZone } from '../../carriers/ctt/clock.js';
import { dpdNetworkZone } from '../../carriers/dpd-uk/clock.js';
import { ELTA_RELAY_ZONE, eltaRelayedRow } from '../../carriers/elta/clock.js';
import { epostGlobalCopyZone, epostGlobalOwnRow } from '../../carriers/epost-global/status.js';
import { ficUtcPlace } from '../../carriers/fedex-international-connect/parser.js';
import { gofoScanZone } from '../../carriers/gofo/clock.js';
import { HUAHAN_ZONE, huahanBeijingArrival, huahanRelayZones } from '../../carriers/huahan/clock.js';
import { imileCountryClock } from '../../carriers/imile/clock.js';
import { koreanLegZones } from '../../carriers/korea-post/clock.js';
import { POSTNL_UTC_RECORD, postnlCustomsZone } from '../../carriers/spring-gds/clock.js';
import { swissPostDestinationZone } from '../../carriers/swiss-post/clock.js';
import { thailandPostForeignOffice } from '../../carriers/thailand-post/clock.js';
import { trackingPlace } from '../../places/trackingLocation.js';
import { keepsZone } from '../../places/zones.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { brandCarrierForNumber, courierClocks, courierZone, universalCarrierHints } from '../shared/hints.js';
import { classifyEvent, localEvent, numberOf, place, result, type UniversalSource, withoutOwnPlace } from '../shared/result.js';
import { relayedWordingStage } from '#status-maps';
import { ship24CourierCode } from './couriers.js';
import { Ship24HttpClient } from './http.js';

const SOURCE: UniversalSource = 'Ship24';
const MAX_EVENTS = 1000;
const MAX_COURIERS = 20;
/**
 * How much sooner than the budget the direct request gives up, so that Ship24
 * still querying the carriers is reported as such rather than as the budget.
 * The browser does not follow a slow direct answer (`browserCanRecover`), so
 * the direct request keeps the rest.
 */
const DIRECT_MARGIN_MS = 1_000;
/** How long a refresh may keep a stored history waiting; most take a few seconds, a stuck carrier query 30. */
const REFRESH_MS = 15_000;
/** The least time left worth asking again with the courier named; most such answers take a second or two. */
const NAMED_COURIER_MIN_MS = 2_000;

const POSTAL_CODE = /\s*\b(?:\d{5}(?:-\d{4})?|[A-Z]\d[A-Z] ?\d[A-Z]\d)$/i;

/**
 * The clock of the US state or Canadian province a location names ("NORTH
 * YORK, ON", "Des Plaines, IL 12345", "Chicago, IL, US"). A code that is also
 * a country's ("IL" is Israel) needs the town to lie in the state, or the
 * country named after it. Any other code needs a scan in North America: an
 * Italian province ("MILANO MI") is no state.
 */
function regionZone(location: string, northAmerican: boolean): string | null {
  const parts = location.split(',').map((part) => part.trim()).filter(Boolean);
  const last = parts.at(-1) ?? '';
  // "CA" after a province is Canada; after a town it is California.
  const country = parts.length > 1 && /^(?:us|usa|united states(?: of america)?)$/i.test(last) ? 'US'
    : (parts.length > 1 && /^canada$/i.test(last)) || (parts.length > 2 && /^ca$/i.test(last)) ? 'CA' : null;
  if (country) parts.pop();
  if (parts.length > 1 && !parts.at(-1)!.replace(POSTAL_CODE, '')) parts.pop();
  const words = (parts.at(-1) ?? '').replace(POSTAL_CODE, '').split(/\s+/);
  const code = parts.length > 1 ? (words.length === 1 ? words[0]! : '') : words.length > 1 ? words.at(-1)! : '';
  const town = parts.length > 1 ? parts.at(-2)! : words.slice(0, -1).join(' ');
  const zone = (country === 'CA' ? null : usStateTimeZone(code)) ?? (country === 'US' ? null : canadaProvinceTimeZone(code));
  if (!zone) return null;
  return country || regionHasTown(code, town) || (northAmerican && !countryCode(code)) ? zone : null;
}

/** 4PX's way of writing a scan abroad: country, state and town ("US  NY  EXAMPLE TOWN 12345"). */
const COUNTRY_STATE_TOWN = /^([A-Z]{2})\s{2,}([A-Z]{2})\s{2,}(\S.*)$/;

/**
 * A scan location's clock: the single clock of the country it names, else of
 * its US state or Canadian province. A feed's one `country` stands for any
 * country the words name.
 */
function locationZone(location: unknown, northAmerican: boolean, country: string | null = null): string | null {
  if (typeof location !== 'string' || !location.trim()) return null;
  const parts = COUNTRY_STATE_TOWN.exec(location.trim());
  if (parts) return countryTimeZone(parts[1]) ?? regionZone(`${parts[3]}, ${parts[2]}, ${parts[1]}`, northAmerican);
  const named = country ?? trackingPlace(location).country;
  return (named ? countryTimeZone(named) : null) ?? regionZone(location, northAmerican);
}

/** Whether a scan's courier works in the US or Canada only, so its state and province codes are theirs. */
function northAmericanCourier(scan: Record<string, unknown>): boolean {
  const courier = isRecord(scan.courier) ? scan.courier : {};
  const country = replyCountry(courier.country_code);
  if (country === 'US' || country === 'CA') return true;
  const name = isRecord(courier.translation) ? courier.translation.name : null;
  const carrier = typeof name === 'string' ? carrierIdFromName(name) : undefined;
  const countries = carrier ? carrierDefinition(carrier).countries ?? [] : [];
  return countries.length > 0 && countries.every((code) => code === 'US' || code === 'CA');
}

/** A country code Ship24 gives, which can be the retired "UK". */
function replyCountry(value: unknown): string | null {
  return typeof value === 'string' ? countryCode(value.trim().toUpperCase() === 'UK' ? 'GB' : value) : null;
}

/** A town and a country code in brackets: "Example Town (DE)". */
const TOWN_CODE = /^[^()]+\(([A-Z]{2})\)$/;

/**
 * The clock of a scan located as a town and a code in brackets, when the code
 * is the country Ship24 gives for the scan's courier and that country keeps
 * one clock. Alone, "(DE)" could be Delaware's. DPD Germany's feed writes its
 * scans so, without an offset, on the digits DPD Germany's own tracker dates
 * on Berlin's clock.
 */
function courierCountryZone(scan: Record<string, unknown>, location: string): string | null {
  const code = TOWN_CODE.exec(location)?.[1];
  const country = isRecord(scan.courier) ? replyCountry(scan.courier.country_code) : null;
  return code && country && replyCountry(code) === country ? countryTimeZone(country) : null;
}

/**
 * UPU events (EMSEVT) by the side of the border they happen on: the origin
 * post's until the item leaves its outward office of exchange, the
 * destination post's from its inward office on. National posts report them in
 * these words too, and EMS's feed in its own ("Posted", "Departed from export
 * office"), at a place written as a code ("GZSGJHHJ").
 */
const UPU_ORIGIN = new Set(['posting/collection', 'arrival at outward office of exchange', 'departure from outward office of exchange',
  'dispatch from outward office of exchange', 'item held at outward office of exchange', 'item presented to export customs/security',
  'item held by export customs/security', 'item returned from export customs/security',
  'posted', 'arrived at export office', 'presented to export customs and security', 'released from export customs and security',
  'departed from export office']);
const UPU_DESTINATION = new Set(['arrival at inward office of exchange', 'item held at inward office of exchange',
  'departure from inward office of exchange', 'item presented to import customs', 'held by import customs', 'held by customs',
  'item returned from customs (import)', 'item into sorting centre', 'item out of sorting centre', 'item held at delivery depot',
  'arrival at delivery office', 'item out for physical delivery', 'item arrival at collection point for pick-up', 'final delivery']);
const RETURNED = /\breturn(?:ed)? to sender\b/i;

/** Where the reply says the parcel travels, for the clocks its scans may keep. */
interface Journey {
  number: string;
  couriers: string[];
  origin: string | null;
  destination: string | null;
  /**
   * The origin, when an S10 suffix does not name another post: Asendia's
   * Swiss numbers are posted at Swiss Post's offices of exchange abroad.
   */
  postOrigin: string | null;
  /** The one country of a parcel that starts and ends there. */
  domestic: string | null;
  /** Whether the parcel crosses a border, so a relay can name a scan abroad as its own. */
  international: boolean;
  /** Whether the parcel starts or ends in the US or Canada. */
  northAmerican: boolean;
  /** The first wall time the item was sent back, after which its UPU events run the other way. */
  returned: string | null;
  /** The one country the reply's couriers name: the partner delivering a parcel DHL's group feed hands abroad. */
  courierCountry: string | null;
  fallback: string | null;
}

/**
 * A courier feed Ship24 relays with an offset its scans never had, by Ship24's
 * crawler code. The digits are the scan's wall clock, placed like an
 * offset-less scan's. Checked against each carrier's own data (2026-10-10):
 * - Canada Post's say -05:00 on every scan, where Canada Post says -04:00 for
 *   Ottawa in October;
 * - UniUni's say Z on the depot's clock, which UniUni's own `pathTime` does too;
 * - GOFO's US feed puts GOFO's -07:00 on the clock GOFO gives the scan
 *   (`processTimeZone`), and names its station (`processLocation`) without a state;
 * - PostNL's say Z on postnl.post's `datetime_local`;
 * - Amazon UK's say Z on the marketplace's clock, which Amazon shows without one;
 * - CTT's say Z, as CTT's own tracker does (carriers/ctt/clock.ts);
 * - 17FEIA's say Z on the wall clocks its own rows keep, and drop the country
 *   of its order data and warehouse steps (carriers/17feia/clock.ts);
 * - iMile's say none, on the recipient country's clock, which iMile's own
 *   tracker shows every scan on (carriers/imile/clock.ts);
 * - GLS Italy's say none, on Italy's clock, as GLS group's copies of the same
 *   scans state it and GLS Italy's own tracker reads it (carriers/gls-it);
 * - Thailand Post's say +07:00 on another post's scan too, whose digits are that
 *   post's clock: Parcelforce's own scan of an item says them in London.
 */
interface Feed {
  /** Ship24's crawler code, which keeps one feed's scans together. */
  code: string;
  /** The zone the feed read the wall clock in to make its instant: 4PX's `tkDate` reads it on China's. */
  shift?: string;
  /**
   * The one country the feed's scans are in, whatever their locations' words:
   * GOFO's US feed names towns without a state, and "Jamaica" is one.
   */
  country?: string;
  /** The one clock the feed shows every scan on, wherever it is, before any other reading. */
  clock?: (journey: Journey) => string | null;
  /** The clock a scan's location and wording name, before any other reading. */
  place?: (location: string, journey: Journey, status: string) => string | null;
  /** Where the feed's scans are, for a parcel that stays in one country, when nothing else places them. */
  home?: (location: string) => string | null;
  /** The last guess for a scan nothing else places: Ship24's own label, Pacific time, for GOFO's. */
  own?: string;
  /** The feed's scans whose offset is real after all, by their wording, whether they name a place, and the place. */
  stated?: (status: string, placed: boolean, timestamp: string, location: string) => boolean;
  /** A scan nothing places keeps its wall clock instead of borrowing a neighbour's or the courier's. */
  walls?: true;
  /** The feed's offsets are as the scans had them: only its offset-less scans are wall clocks, which borrow. */
  keepsOffsets?: true;
  /** An offset-less scan nothing places takes the offset of the feed's scan before it. */
  borrowsOffset?: true;
}

/** 17FEIA's words in Ship24's status, without the label or "OTHER" after them. */
const feiaWords = (status: string): string => status.replace(/,\s*[^,]*$/, '').trim();

const RELABELLED_FEEDS: Readonly<Record<string, Omit<Feed, 'code'>>> = {
  // Cainiao gives each scan the offset of where it was made, except the last mile's forecast ("Carrier update"),
  // written seconds after the sorting centre's departure on that centre's clock.
  'cainiao-tracking': { keepsOffsets: true, borrowsOffset: true },
  'canada-post-tracking': {},
  'uniuni-tracking': {},
  'gofo-express-tracking': { country: 'US', place: (location, _journey, status) => gofoScanZone(location, status), own: 'America/Los_Angeles' },
  // PostNL's label creation and processing record name no country and keep UTC, and so do its customs stamps
  // wherever they are, but for two it writes on Amsterdam's clock (carriers/spring-gds/clock.ts).
  'postnl-tracking': { stated: (status, placed, timestamp) => postnlCustomsZone(status, timestamp) === 'UTC' || (!placed && POSTNL_UTC_RECORD.test(status.trim())) },
  'amazon-uk-tracking': { home: () => 'Europe/London' },
  'portugal-ctt-tracking': { place: (location, journey) => cttSiteZone(location, [journey.origin, journey.destination]), home: portugalZone },
  '4px-tracking': { shift: 'Asia/Shanghai' },
  // A status is 17FEIA's words, then its label or "OTHER".
  'feia-tracking': { place: (location, _journey, status) => seventeenFeiaCopyZone(feiaWords(status), location), walls: true },
  // A country of several clocks keeps its wall clocks, as iMile's adapter does, not iMile's Dubai clock.
  'imile-tracking': { clock: (journey) => journey.destination ? imileCountryClock(journey.destination) : null, walls: true },
  // Its depots' names need not name Italy, and neither the parcel's clock nor GLS's catalog clock is the Italian network's.
  'gls-italy-tracking': { clock: () => 'Europe/Rome', keepsOffsets: true },
  // DHL's feed relays the rows of DHL's German parcel network with no offset and no place for the
  // delivery base's and the delivery vehicle's steps ("loaded onto the delivery vehicle").
  'dhl-express-tracking': { keepsOffsets: true },
  // wnDirect (Asendia UK) gives every row on London's clock with no offset, Asendia's sites in the US and its
  // partners' receipts abroad too: the minutes La Poste and Hermes Germany date the same steps with their offsets.
  // Ship24 can call a parcel handed to La Poste French from end to end, whose clock read them an hour early.
  'wndirect-tracking': { clock: () => 'Europe/London', keepsOffsets: true },
  // Its UTC instants (below) are the epochs LM Parcel makes by reading each scan's wall clock on China's, abroad too
  // (carriers/lm-parcel): read back on China's clock, they give the wall clock.
  'lm-parcel-tracking': { shift: 'Asia/Shanghai' },
  // Thailand Post's own scans are Bangkok's, as their +07:00 says; another post's, at "International (<country>)", are
  // that post's wall clock under the same offset (carriers/thailand-post/clock.ts).
  'th-post-tracking': { stated: (_status, _placed, _timestamp, location) => !thailandPostForeignOffice(location), walls: true },
};

/**
 * Feeds whose clocks only their whole history tells, read as the carrier's own adapter reads them. HuaHan's gives
 * its rows without codes, newest first, and relays the carrier delivering the parcel after the hand-off: Landmark
 * Global's rows on Landmark's US Central clock, another's on the destination's when it keeps one, and its own arrival
 * at the destination airport on Beijing's (carriers/huahan).
 * Each feed gives its scans' zones, null to leave a scan to the readings below.
 */
const HISTORY_FEEDS: ReadonlyMap<string, (statuses: readonly string[], journey: Journey) => readonly (string | null)[]> = new Map([
  ['hh-exp-cn-tracking', (statuses, journey) => huahanRelayZones(statuses.map((description) => ({ description })), journey.destination)
    .map((zone, index) => zone ?? (huahanBeijingArrival(statuses[index]!) ? HUAHAN_ZONE : null))],
  // Korea Post's, newest first, on Korea's clock until the item leaves Korea, whose offices it can write as codes
  // ("KG." and the office) that read as another country's (carriers/korea-post/clock.ts).
  ['kpost-tracking', (statuses, journey) => koreanLegZones(statuses, journey.number)],
  ['dhl-group-tracking', dhlDestinationLeg],
]);

const DHL_ARRIVED = /^the shipment has arrived in the destination country/i;
const DHL_SENT_BACK = /\b(?:return(?:ed)? to (?:the )?sender|back to the sender)\b/i;

/**
 * DHL's group feed relays DHL's German parcel network without places, each row on the wall clock of the place
 * that recorded it: from the shipment's arrival in the destination country on, the destination's, where DHL's own
 * adapter places them, until it is sent back. The destination is the reply's, else the country of the partner its
 * other courier names (An Post's Ireland). Newest first.
 */
function dhlDestinationLeg(statuses: readonly string[], journey: Journey): (string | null)[] {
  const arrived = statuses.findIndex((status) => DHL_ARRIVED.test(status.trim()));
  const country = journey.destination ?? journey.courierCountry;
  const zone = arrived >= 0 && country && country !== 'DE' ? countryTimeZone(country) : null;
  let back = -1;
  for (let index = 0; index <= arrived; index += 1) if (DHL_SENT_BACK.test(statuses[index]!)) back = index;
  return statuses.map((_, index) => zone && index <= arrived && index > back ? zone : null);
}

/**
 * Feeds whose location names the network that recorded a scan, not a place: DPD UK's names DPD's networks
 * abroad ("Dpd (schweiz) Ag"), whose scans keep their countries' clocks (carriers/dpd-uk/clock.ts). DPD's group
 * feed relays the same network's scans without a place, to the second, at the minute DPD UK's copy gives.
 */
const RECORDER_FEEDS: ReadonlyMap<string, { zone: (recorder: string) => string | null; relay: string }> =
  new Map([['dpd-uk-tracking', { zone: dpdNetworkZone, relay: 'dpd-tracking' }]]);

/**
 * wnDirect's message rows, which Ship24 relays by their heading alone, "Information": one at the minute the parcel is
 * processed down the packet line, beside the delivering carrier's pre-advice, and one at the minute Asendia sends the
 * customs data. The heading names nothing, so the row is no scan.
 */
function headingAlone(scan: Record<string, unknown>): boolean {
  return isRecord(scan.courier) && scan.courier.crawler_code === 'wndirect-tracking'
    && typeof scan.status === 'string' && scan.status.trim().toLowerCase() === 'information';
}

/** A scan's offset-less wall clock to the minute. */
const wallMinute = (timestamp: unknown): string | null => typeof timestamp === 'string' && !EXPLICIT_OFFSET_PATTERN.test(timestamp)
  ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.exec(timestamp)?.[0] ?? null : null;

/** The clocks of the networks the recorder feeds' scans name, by scan, and of their relays' copies. */
function recorderZones(events: readonly unknown[]): Map<unknown, string> {
  const zones = new Map<unknown, string>();
  const fed = (scan: unknown, code: string): scan is Record<string, unknown> =>
    isRecord(scan) && isRecord(scan.courier) && scan.courier.crawler_code === code;
  for (const [code, { zone, relay }] of RECORDER_FEEDS) {
    const minutes = new Map<string, string | null>();
    for (const scan of events) {
      if (!fed(scan, code) || typeof scan.location !== 'string' || scan.location.length > 120) continue;
      const read = zone(scan.location);
      const minute = wallMinute(scan.timestamp);
      if (!read || !minute) continue;
      zones.set(scan, read);
      minutes.set(minute, minutes.has(minute) && minutes.get(minute) !== read ? null : read);
    }
    for (const scan of events) {
      if (!fed(scan, relay) || (typeof scan.location === 'string' && scan.location.trim())) continue;
      const minute = wallMinute(scan.timestamp);
      const read = minute ? minutes.get(minute) : null;
      if (read) zones.set(scan, read);
    }
  }
  return zones;
}

/** The zones the history feeds give their scans, by scan. */
function historyZones(events: readonly unknown[], journey: Journey): Map<unknown, string> {
  const zones = new Map<unknown, string>();
  for (const [code, read] of HISTORY_FEEDS) {
    const scans = events.filter((scan): scan is Record<string, unknown> & { status: string } => isRecord(scan)
      && isRecord(scan.courier) && scan.courier.crawler_code === code && typeof scan.status === 'string');
    if (scans.length) read(scans.map((scan) => scan.status), journey).forEach((zone, index) => zone && zones.set(scans[index], zone));
  }
  return zones;
}

/** ePost Global's feed, whose partners' rows its own tracker keeps on their wall clocks. */
const EPOST_GLOBAL_FEED = 'epostglobal-tracking';

/** The feed a scan came from (`courier.crawler_code`). */
function feedCode(scan: Record<string, unknown>): string | null {
  return isRecord(scan.courier) && typeof scan.courier.crawler_code === 'string' ? scan.courier.crawler_code : null;
}

/** The wordings of one feed's scans, newest first. */
function feedStatuses(events: readonly unknown[], code: string): string[] {
  return events.flatMap((scan) => isRecord(scan) && feedCode(scan) === code && typeof scan.status === 'string' ? [scan.status] : []);
}

function feedOf(scan: Record<string, unknown>): Feed | null {
  const code = isRecord(scan.courier) ? scan.courier.crawler_code : null;
  return typeof code === 'string' && Object.hasOwn(RELABELLED_FEEDS, code) ? { code, ...RELABELLED_FEEDS[code] } : null;
}

/**
 * Feeds whose offset-less timestamps are UTC instants, not wall clocks. InPost
 * UK's give the instants InPost's hub dates with an offset, which Collect+'s
 * copies of the same scans date "+01:00" on London's summer clock (2026-10-16).
 * LM Parcel's give the instant of its epoch, whose `datetime` says Z. So are the
 * rows at Canada Post's facility in FedEx International Connect's feed, which its
 * adapter reads on UTC: on Toronto's clock, a hub scan came five hours late.
 */
const UTC_FEEDS = new Set(['inpost-uk-tracking', 'lm-parcel-tracking']);

/**
 * DPD China's label in DPD's group feed: the oldest scan of a number its depot issued (carriers/dpd-cn), "Parcel
 * handed" with no place, on UTC's digits at the second DPD China's own tracker gives "Order Created". Days before a
 * depot has the parcel, it is no acceptance, so it takes that tracker's words; the feed's next "Parcel handed" is the
 * depot's, on China's clock.
 */
function dpdChinaLabel(scans: readonly unknown[], number: string): unknown {
  if (!/^8415\d{10}$/.test(number)) return undefined;
  const oldest = scans.filter(isRecord).sort((one, other) => String(one.timestamp) < String(other.timestamp) ? -1 : 1)[0];
  return oldest && feedCode(oldest) === 'dpd-tracking' && !oldest.location && /^parcel handed[.!]?$/i.test(String(oldest.status).trim()) ? oldest : undefined;
}

function utcClock(scan: Record<string, unknown>, utcRow: unknown): unknown {
  const code = isRecord(scan.courier) ? scan.courier.crawler_code : null;
  const utc = scan === utcRow || (typeof code === 'string' && UTC_FEEDS.has(code)) || (typeof scan.location === 'string' && ficUtcPlace(scan.location));
  return utc && typeof scan.timestamp === 'string'
    && !EXPLICIT_OFFSET_PATTERN.test(scan.timestamp) ? `${scan.timestamp}Z` : scan.timestamp;
}

/**
 * Mainfreight's air and ocean jobs list planned milestones beside those that happened, and its
 * own tracker marks them "(Estimated)" (carriers/mainfreight). Its feed here drops the mark, so a
 * milestone whose clock has yet to come anywhere on Earth is a plan, not a scan.
 */
const PLANNING_FEEDS = new Set(['mainfreight-tracking']);

/**
 * The milestones of a Mainfreight air or ocean job, as its feed words them. The job's scans are
 * the port's or site's wall clock, wherever that is (carriers/mainfreight), so a job with one
 * leaves its unplaced scans on their wall clocks rather than on Mainfreight's catalog clock or
 * routing's, New Zealand's, which only its transport scans there keep.
 */
const FORWARDING_MILESTONES = /^(?:booking confirmation sent|pick ?up cartage (?:advised|complete)|origin customs cleared|departure from first load port|arrival at final discharge port|customs clearance (?:commenced|finalised)|cargo (?:available|delivered))$/i;

function forwardingJob(scans: unknown[]): boolean {
  return scans.some((scan) => isRecord(scan) && isRecord(scan.courier) && scan.courier.crawler_code === 'mainfreight-tracking'
    && typeof scan.status === 'string' && FORWARDING_MILESTONES.test(scan.status.trim()));
}

/**
 * ECMS dates a flight row by the flight's day alone, at midnight sharp, recorded hours later
 * (carriers/ecms-express). Ship24 relays that midnight as UTC's: the row keeps its day.
 */
const MIDNIGHT_UTC = /^(\d{4}-\d{2}-\d{2})T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:00)$/;
const ECMS_FLIGHTS = new Set(['flight departure', 'flight arrival']);

function flightDay(scan: Record<string, unknown>): string | null {
  const courier = isRecord(scan.courier) ? scan.courier : null;
  const name = isRecord(courier?.translation) ? courier.translation.name : null;
  if (courier?.crawler_code !== 'ecms-express-tracking' && !(typeof name === 'string' && carrierIdFromName(name) === 'ecms-express')) return null;
  const day = typeof scan.timestamp === 'string' ? MIDNIGHT_UTC.exec(scan.timestamp)?.[1] : undefined;
  return day && typeof scan.status === 'string' && ECMS_FLIGHTS.has(scan.status.trim().toLowerCase()) ? day : null;
}

function planned(scan: Record<string, unknown>, event: CarrierEvent, now: number): boolean {
  const code = isRecord(scan.courier) ? scan.courier.crawler_code : null;
  if (typeof code !== 'string' || !PLANNING_FEEDS.has(code)) return false;
  const moment = event.time ? DateTime.fromISO(event.time)
    : typeof event.local_time === 'string' ? firstOccurrence(DateTime.fromISO(event.local_time, { zone: 'UTC+14' })) : null;
  return Boolean(moment?.isValid && moment.toMillis() > now);
}

/**
 * Feeds whose sentences name the shipment they are about, as DHL eCommerce UK's tracker does
 * (carriers/dhl-ecommerce-uk). DHL Parcel UK's feed can carry another shipment's row ("Your
 * shipment <another number> is part delivered"), which DHL's own page would refuse.
 */
const NAMING_FEEDS = new Set(['dhlparcel-uk-tracking']);

/** The numbers a naming feed's scan names; none for another feed's. */
function namedNumbers(scan: Record<string, unknown>): string[] {
  const code = isRecord(scan.courier) ? scan.courier.crawler_code : null;
  if (typeof code !== 'string' || !NAMING_FEEDS.has(code) || typeof scan.status !== 'string') return [];
  return Array.from(scan.status.matchAll(/\bshipment\s+(\d{7,})\b/gi), (match) => match[1]!);
}

/**
 * Whether a naming feed's scan names a number that is neither the one asked for nor one Ship24
 * lists for the parcel, in a reply whose other scans of such a feed name the parcel: a feed that
 * names only a number Ship24 does not list keeps its scans.
 */
function anotherShipment(scan: Record<string, unknown>, numbers: ReadonlySet<string>, named: boolean): boolean {
  return named && namedNumbers(scan).some((value) => !numbers.has(value));
}

/** The number asked for and those Ship24 lists for the same parcel. */
function parcelNumbers(data: Record<string, unknown>, number: string): Set<string> {
  const listed = Array.isArray(data.tracking_numbers) ? data.tracking_numbers.slice(0, MAX_COURIERS) : [];
  return new Set([number, ...listed.flatMap((entry) => isRecord(entry) && typeof entry.tracking_number === 'string'
    ? [entry.tracking_number.toUpperCase().replace(/[\s.-]/g, '')] : [])]);
}

/** A relabelling feed's timestamp as the scan's wall clock; any other is left as Ship24 sent it. */
function feedClock(timestamp: unknown, feed: Feed | null, scan: Record<string, unknown>): unknown {
  if (!feed || feed.keepsOffsets || typeof timestamp !== 'string' || !EXPLICIT_OFFSET_PATTERN.test(timestamp)) return timestamp;
  if (feed.stated && typeof scan.status === 'string' && feed.stated(scan.status, Boolean(place(scan.location)), timestamp,
    typeof scan.location === 'string' ? scan.location : '')) return timestamp;
  if (!feed.shift) return timestamp.replace(EXPLICIT_OFFSET_PATTERN, '');
  const shifted = DateTime.fromISO(timestamp, { setZone: true }).setZone(feed.shift);
  return shifted.isValid ? shifted.toISO({ includeOffset: false, suppressMilliseconds: true }) : timestamp;
}

/**
 * The zone of a scan Swiss Post's feed relays from the destination post: the
 * feed keeps Swiss Post's offset, on digits that are that office's wall clock
 * (carriers/swiss-post/clock.ts). Null for any other scan.
 */
function swissPostRelayZone(scan: Record<string, unknown>, journey: Journey): string | null {
  if (!isRecord(scan.courier) || scan.courier.crawler_code !== 'swiss-post-tracking') return null;
  return swissPostDestinationZone(typeof scan.status === 'string' ? scan.status : '',
    typeof scan.location === 'string' ? scan.location : '', journey.destination);
}

/** ELTA's tracker's feed and ELTA Courier's, by crawler code: whether a scan without a place is the postal union's. */
const ELTA_FEEDS: ReadonlyMap<string, boolean> = new Map([['elta-tracking', true], ['elta-courier-tracking', false]]);

/**
 * The zone of a row ELTA's feeds take from the postal union's network, UTC+3 all year, whose copy in ELTA
 * Courier's feed names the destination country (carriers/elta/clock.ts). Null for any other scan.
 */
function eltaRelayZone(scan: Record<string, unknown>): string | null {
  const placeless = isRecord(scan.courier) && typeof scan.courier.crawler_code === 'string'
    ? ELTA_FEEDS.get(scan.courier.crawler_code) : undefined;
  return placeless !== undefined && typeof scan.status === 'string'
    && eltaRelayedRow(scan.status, typeof scan.location === 'string' ? scan.location : undefined, placeless) ? ELTA_RELAY_ZONE : null;
}

/**
 * Correos's copy of the origin post's scan on an item from abroad
 * (carriers/correos-spain/clock.ts): that post's zone. Undefined for any other
 * scan. The courier is the scan's, else the reply's only one.
 */
function correosOriginCopy(scan: Record<string, unknown>, journey: Journey): string | null | undefined {
  const named = isRecord(scan.courier) && isRecord(scan.courier.translation) ? scan.courier.translation.name : undefined;
  const name = named ?? (journey.couriers.length === 1 ? journey.couriers[0] : undefined);
  return typeof name === 'string' && carrierIdFromName(name) === 'correos-spain' && typeof scan.status === 'string'
    ? correosOriginZone(journey.number, { wording: scan.status }) : undefined;
}

function journeyOf(data: Record<string, unknown>, events: unknown[], number: string, couriers: string[], fallback: string | null): Journey {
  // An S10 item's suffix is its origin post's country.
  const suffix = /^[A-Z]{2}\d{9}[A-Z]{2}$/.test(number) ? replyCountry(number.slice(-2)) : null;
  const origin = replyCountry(data.origin_country_code) ?? suffix;
  const destination = replyCountry(data.destination_country_code);
  const returned = events.flatMap((scan) => isRecord(scan) && typeof scan.status === 'string' && RETURNED.test(scan.status)
    && typeof scan.timestamp === 'string' ? [scan.timestamp.slice(0, 19)] : []).sort()[0] ?? null;
  const countries = new Set((Array.isArray(data.couriers) ? data.couriers.slice(0, MAX_COURIERS) : [])
    .flatMap((courier) => isRecord(courier) ? [replyCountry(courier.country_code)].filter((code) => code !== null) : []));
  const courierCountry = countries.size === 1 ? [...countries][0]! : null;
  return { number, couriers, origin, destination, fallback, returned, courierCountry,
    postOrigin: !suffix || suffix === origin ? origin : null,
    domestic: origin && origin === destination ? origin : null,
    international: Boolean(origin && destination && origin !== destination),
    northAmerican: [origin, destination].some((country) => country === 'US' || country === 'CA') };
}

/** The clock of the country a UPU event's words place it in, for an item on its way out. */
function upuZone(journey: Journey, scan: Record<string, unknown>, wall: string): string | null {
  if (!journey.international || typeof scan.status !== 'string' || (journey.returned && wall > journey.returned)) return null;
  const status = scan.status.trim().toLowerCase();
  const country = UPU_ORIGIN.has(status) ? journey.postOrigin
    : UPU_DESTINATION.has(status) || status.startsWith('unsuccessful delivery') ? journey.destination : null;
  return country ? countryTimeZone(country) : null;
}

/** The postal union's and EMS's feeds, which relay the destination post's scans. */
const POSTAL_FEEDS = new Set(['upu-tracking', 'ems-tracking']);
const US_ZIP = /^\d{5}(?:-\d{4})?$/;

/**
 * A ZIP Code alone, in a postal feed's scan of an item bound for the US, is the
 * delivery office's: EMS's feed gives its "Out for delivery" there on that
 * office's wall clock. It is read in the ZIP's state.
 */
function postalZipZone(journey: Journey, scan: Record<string, unknown>, location: string, wall: string): string | null {
  const code = isRecord(scan.courier) ? scan.courier.crawler_code : null;
  if (journey.destination !== 'US' || !journey.international || (journey.returned && wall > journey.returned)
    || typeof code !== 'string' || !POSTAL_FEEDS.has(code) || !US_ZIP.test(location)) return null;
  return usStateTimeZone(usZipState(location));
}

/**
 * The zone of a scan whose timestamp names no offset, or a relabelling
 * feed's: it is the scanning carrier's wall clock. Its location's clock comes
 * first (as the feed reads its own sites and stations, then by the names it holds,
 * then a bracketed code its courier's country confirms, then a postal feed's
 * ZIP Code on an item bound for the US), but Argentina's post writes an item from
 * abroad on UTC; then
 * the country of a parcel that never leaves it, then the side of the border a
 * UPU event's words name. A courier name is the feed that relayed the scan,
 * not where it happened: a national post relays the destination's scans under
 * its own name. So for a parcel that crosses a border, those are all.
 * Otherwise the feed's home clock follows. Null when none of them places it.
 */
function placedZone(journey: Journey, scan: Record<string, unknown>, wall: string, feed: Feed | null): Placed | null {
  const location = typeof scan.location === 'string' ? scan.location.trim() : '';
  const argentine = journey.postOrigin !== 'AR' && ARGENTINE_OFFICE.test(location) ? argentinaInwardZone(wall) : null;
  if (argentine) return { zone: argentine, basis: 'carrier' };
  const located = feed?.place?.(location, journey, typeof scan.status === 'string' ? scan.status : '')
    ?? locationZone(location, journey.northAmerican || northAmericanCourier(scan), feed?.country ?? null)
    ?? courierCountryZone(scan, location) ?? postalZipZone(journey, scan, location, wall);
  if (located) return { zone: located, basis: 'place' };
  // The parcel's one country places no scan: it is the destination's clock.
  const domestic = journey.domestic ? countryTimeZone(journey.domestic) : null;
  if (domestic) return { zone: domestic, basis: 'destination' };
  const worded = upuZone(journey, scan, wall);
  if (worded) return { zone: worded, basis: 'place' };
  const home = journey.international ? null : feed?.home?.(location);
  return home ? { zone: home, basis: 'carrier' } : null;
}

/** A zone and how it was chosen, as a carrier's deduced clock says it (`time_zone_basis`). */
interface Placed { zone: string; basis: 'place' | 'neighbour' | 'destination' | 'carrier' }

/** The zone, carrier's, of a clock a step other than the scan's place gives. */
const carrierZone = (zone: string | null | undefined): Placed | null => zone ? { zone, basis: 'carrier' } : null;

/**
 * For a parcel not known to cross a border, the clock of the courier the scan
 * itself names, when it has one. A name joining two ("WnDirect/Asendia UK")
 * keeps the clock its parts share.
 */
function scanCourierZone(journey: Journey, scan: Record<string, unknown>, wall: string): string | null {
  if (journey.international) return null;
  const name = isRecord(scan.courier) && isRecord(scan.courier.translation) ? scan.courier.translation.name : undefined;
  if (typeof name !== 'string' || name.length > 80) return null;
  const zones = name.split('/').map((part) => part.trim()).filter(Boolean)
    .map((part) => courierZone(part, journey.number, wall)).filter((zone): zone is string => zone !== null);
  return zones.length ? sharedClockZone(zones, wall) : null;
}

/**
 * For a parcel that stays in one country, the clock every courier the reply
 * names keeps at that moment (La Poste and its Chronopost leg), else the zone
 * routing passes for the parcel's carrier.
 */
function namedZone(journey: Journey, wall: string, scan?: Record<string, unknown>): string | null {
  if (journey.international) return null;
  const zones = journey.couriers.map((name) => courierZone(name, journey.number, wall));
  const named = zones.length && zones.every((zone): zone is string => zone !== null) ? sharedClockZone(zones, wall) : null;
  return named ?? routedZone(journey, wall, scan);
}

/**
 * The zone routing passes for the parcel's carrier, unless the courier the
 * scan names, else every courier the reply names, keeps only other clocks:
 * DPD's scans of a parcel routed as ePost Global's keep a European clock,
 * not Los Angeles's. Such a scan keeps its wall clock.
 */
function routedZone(journey: Journey, wall: string, scan?: Record<string, unknown>): string | null {
  const zone = journey.fallback;
  const own = scan && isRecord(scan.courier) && isRecord(scan.courier.translation) ? scan.courier.translation.name : undefined;
  const names = typeof own === 'string' && own.length <= 80 ? [own] : journey.couriers;
  const elsewhere = (name: string) => {
    const clocks = courierClocks(name, journey.number);
    return clocks.length > 0 && clocks.every((clock) => !sharedClockZone([zone!, clock], wall));
  };
  return zone && names.length && names.every(elsewhere) ? null : zone;
}

/**
 * A wording no shared rule reads, by the map of the courier Ship24 names on the scan, where that map reads its
 * wordings whole: Shippit's "Packing order" comes under Shippit's name, without the code its adapter reads.
 */
function courierReading(scan: Record<string, unknown>, description: string): Pick<CarrierEvent, 'stage' | 'stage_source'> | undefined {
  const name = isRecord(scan.courier) && isRecord(scan.courier.translation) ? scan.courier.translation.name : undefined;
  const carrier = typeof name === 'string' && name.length <= 80 ? carrierIdFromName(name) : null;
  const stage = carrier ? relayedWordingStage(carrier, description) : undefined;
  return stage && classifyEvent(description, stage);
}

/** The country a scan's location names ("USA", "US  NY  EXAMPLE TOWN"), or null. */
function locationCountry(location: unknown): string | null {
  if (typeof location !== 'string' || !location.trim()) return null;
  return COUNTRY_STATE_TOWN.exec(location.trim())?.[1] ?? trackingPlace(location).country;
}

const CODES = Array.from({ length: 26 * 26 }, (_, index) => String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26)));
const US_ZONES = new Set(CODES.map(usStateTimeZone).filter(Boolean));
const CANADA_ZONES = new Set(CODES.map(canadaProvinceTimeZone).filter(Boolean));

/** The country whose clock a placed scan was read on, when only one keeps that zone. */
function zoneCountry(zone: string): string | null {
  return timeZoneCountry(zone) ?? (US_ZONES.has(zone) ? 'US' : CANADA_ZONES.has(zone) ? 'CA' : null);
}

/**
 * Feeds that write Z on the delivering post's wall clocks abroad, by their home country, where their
 * own scans' Z is an instant: Australia Post's gives DHL's delivery in Germany at its Berlin digits
 * with Z, where Australia Post's own tracker gives +01:00, and its scans in Australia as instants.
 */
const ABROAD_WALL_FEEDS: ReadonlyMap<string, string> = new Map([['australia-post-tracking', 'AU']]);
const UPU_FEED = 'upu-tracking';
const ZULU = /(?:\.\d+)?Z$/;

/**
 * A scan of a feed in `ABROAD_WALL_FEEDS` dated with Z: its digits, and its feed's home country.
 * Ship24 lists the postal union's copy of the scan beside it, at the same digits without an offset.
 */
function zuluWall(scan: Record<string, unknown>): { digits: string; home: string } | null {
  const code = isRecord(scan.courier) ? scan.courier.crawler_code : null;
  const home = typeof code === 'string' ? ABROAD_WALL_FEEDS.get(code) : undefined;
  return home && typeof scan.timestamp === 'string' && ZULU.test(scan.timestamp)
    ? { digits: scan.timestamp.replace(ZULU, ''), home } : null;
}

/** A scan read so far: a wall clock, with its feed, the country it names and the zone that places it. */
interface Reading {
  event: CarrierEvent; wall: string | null; feed: Feed | null; country: string | null; zone: string | null; basis?: Placed['basis'];
  /** Whether it is the postal union's copy of a scan. */
  upu?: boolean;
  zulu?: { digits: string; home: string } | null;
  /** The wall clock and the whole-hour offset, as a zone, of a scan whose timestamp names both. */
  stated?: { wall: string; zone: string } | null;
  /** The feed it came from (`courier.crawler_code`). */
  courier?: string;
}

/**
 * Feeds that relay another feed's scans. DPD's group service repeats Jadlog's
 * scans, a bare "In transit" with no place, seconds after the minute Jadlog dates them.
 */
const RELAYING_FEEDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([['dpd-tracking', new Set(['dpd-br-tracking'])]]);

const minuteOf = (event: CarrierEvent) => event.time ? Math.floor(Date.parse(event.time) / 60_000) : Number.NaN;

/**
 * Whether a relaying feed's scan with no place repeats a scan with no place of
 * the feed it relays, at the same minute and stage, as Jadlog's adapter drops
 * the group's copies of its scans (carriers/jadlog/identity.ts).
 */
function relayedCopy(index: number, events: readonly CarrierEvent[], readings: readonly Reading[]): boolean {
  const sources = RELAYING_FEEDS.get(readings[index]!.courier ?? '');
  const copy = events[index]!;
  const minute = minuteOf(copy);
  return !!sources && !copy.location && !!copy.stage && Number.isFinite(minute)
    && events.some((event, other) => sources.has(readings[other]!.courier ?? '') && !event.location
      && event.stage === copy.stage && minuteOf(event) === minute);
}

/** The instant of a scan's own digits read as UTC, when it came without an offset. */
const utcDigits = ({ wall }: Reading) => wall ? Date.parse(`${wall}Z`) : Number.NaN;

/**
 * Whether a scan without an offset is another feed's scan again in UTC digits: the same words, whose instant is those
 * digits to the second. A line that relays its last mile's scans can turn them to UTC, and no zone chosen here reads
 * them right. A scan already read at its own digits, as on London's clock in winter, is dated right. Two scans that
 * each look like the other's copy, as on clocks eight hours ahead and eight behind, do not say which one is: both stay.
 */
function utcCopy(index: number, events: readonly CarrierEvent[], readings: readonly Reading[]): boolean {
  const { courier, event: { description } } = readings[index]!;
  const digits = utcDigits(readings[index]!);
  const instant = Date.parse(events[index]!.time ?? '');
  // A scan told to the minute alone could be another one of the same words, hours apart.
  return !!description && digits % 60_000 > 0 && Number.isFinite(instant) && instant !== digits
    && events.some((event, other) => other !== index && !!event.time && readings[other]!.courier !== courier
      && event.description === description && Date.parse(event.time) === digits && utcDigits(readings[other]!) !== instant);
}

/**
 * A scan dated with Z by a feed that writes Z on wall clocks abroad, read on the zone its postal
 * union copy at the same minute is placed on, when that zone is outside the feed's home country.
 */
function zuluAbroad(reading: Reading, readings: readonly Reading[]): CarrierEvent | null {
  const { zulu } = reading;
  if (!zulu || reading.country === zulu.home) return null;
  const zone = readings.find((other) => other.upu && other.zone && other.wall?.slice(0, 16) === zulu.digits.slice(0, 16)
    && (!reading.country || keepsZone(reading.country, other.zone))
    && (!reading.event.location || !other.event.location || reading.event.location.toLowerCase() === other.event.location.toLowerCase())
    && (reading.event.description === other.event.description
      || [reading.event.description, other.event.description].every(label => /^unsuccessful delivery\b/i.test(label ?? ''))
      || (reading.event.stage === 'delivered' && other.event.stage === 'delivered'))
    && !keepsZone(zulu.home, other.zone))?.zone;
  const instant = zone ? firstOccurrence(DateTime.fromISO(zulu.digits, { zone })) : null;
  return zone && instant?.isValid ? { ...reading.event, time: instant.toUTC().toISO(), time_zone: zone, time_zone_basis: 'neighbour' } : null;
}

/**
 * The zone a relabelling feed's scan borrows when nothing places it, a guess:
 * the zone of the nearest earlier scan of the same feed that is placed, else
 * of the nearest later one. The scans of one feed are mostly one network's,
 * which rarely changes clocks between two of them. A scan whose location
 * names a country only borrows from one in the same: Canada Post relays
 * USPS's scans ("CHICAGO,USA"), which a Toronto scan's clock does not place.
 * On a parcel that crosses a border, a scan before every placed one only
 * borrows from one in the origin country: the parcel may not have left it,
 * and the destination's pre-advice (4PX's USPS label) can come first.
 */
function borrowedZone(readings: readonly Reading[], reading: Reading, journey: Journey): string | null {
  let earlier: Reading | null = null, later: Reading | null = null;
  for (const other of readings) {
    if (!other.zone || !other.wall || other.feed?.code !== reading.feed?.code || !reading.wall) continue;
    const country = other.country ?? zoneCountry(other.zone);
    if (reading.country && country !== reading.country) continue;
    if (other.wall <= reading.wall) {
      if (!earlier || other.wall > earlier.wall!) earlier = other;
    } else if ((reading.country || !journey.international || country === journey.origin) && (!later || other.wall < later.wall!)) {
      later = other;
    }
  }
  return earlier?.zone ?? later?.zone ?? null;
}

const STATED_OFFSET = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?([+-])(\d{2}):?00$/;

function statedOffset(scan: Record<string, unknown>): { wall: string; zone: string } | null {
  const match = typeof scan.timestamp === 'string' ? STATED_OFFSET.exec(scan.timestamp) : null;
  const hours = Number(match?.[3]);
  // `Etc/GMT` zones count westward: UTC+8 is `Etc/GMT-8`.
  return match && hours <= 14 ? { wall: match[1]!, zone: hours ? `Etc/GMT${match[2] === '+' ? '-' : '+'}${hours}` : 'UTC' } : null;
}

/** The offset of the feed's nearest scan before one that names none, else of the nearest after it. */
function borrowedOffset(readings: readonly Reading[], reading: Reading): string | null {
  const stated = readings.flatMap((other) => other.stated && other.feed?.code === reading.feed?.code ? [other.stated] : [])
    .sort((a, b) => a.wall < b.wall ? -1 : 1);
  return (stated.filter(({ wall }) => wall <= reading.wall!).at(-1) ?? stated[0])?.zone ?? null;
}

/**
 * The carrier Ship24 follows the parcel to and its number: a number it lists
 * for the parcel beside the one asked, which the newest scan's courier follows
 * too (`crawler_codes`) and that courier's carrier's own rule claims, as Hermes
 * Germany's barcode for a parcel wnDirect hands to it. Only one such pair
 * names the partner.
 */
function listedPartner(data: Record<string, unknown>, events: readonly unknown[], number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const instant = (scan: Record<string, unknown>) => {
    const time = typeof scan.datetime === 'string' ? scan.datetime : scan.timestamp;
    return typeof time === 'string' ? Date.parse(time) : Number.NaN;
  };
  const newest = events.filter(isRecord).filter((scan) => Number.isFinite(instant(scan)))
    .reduce<Record<string, unknown> | null>((best, scan) => !best || instant(scan) > instant(best) ? scan : best, null);
  const courier = newest && isRecord(newest.courier) ? newest.courier : null;
  const code = courier?.crawler_code;
  const name = courier && isRecord(courier.translation) ? courier.translation.name : undefined;
  if (typeof code !== 'string' || typeof name !== 'string') return {};
  const listed = Array.isArray(data.tracking_numbers) ? data.tracking_numbers.slice(0, MAX_COURIERS) : [];
  const pairs = new Map<string, { carrier: string; id: string }>();
  for (const entry of listed) {
    if (!isRecord(entry) || typeof entry.tracking_number !== 'string' || !Array.isArray(entry.crawler_codes)
      || !entry.crawler_codes.includes(code)) continue;
    const id = entry.tracking_number.toUpperCase().replace(/[\s.-]/g, '');
    if (id === number || !/^[A-Z0-9]{4,40}$/.test(id)) continue;
    const carrier = carrierIdFromName(name) ?? brandCarrierForNumber(name, id);
    if (carrier && (detectCarrierMatch(id).candidates as readonly string[]).includes(carrier)) pairs.set(`${carrier} ${id}`, { carrier, id });
  }
  const [partner, ...others] = pairs.values();
  return partner && !others.length ? { delivery_carrier: partner.carrier, delivery_tracking_number: partner.id } : {};
}

export function parseShip24Response(payload: unknown, trackingNumber: string, timezone: string | null = null, now = Date.now()): CarrierResult {
  const number = numberOf(trackingNumber);
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
  if (!data || data.tracking_number !== number || data.error
    || (data.events !== undefined && (!Array.isArray(data.events) || data.events.length > MAX_EVENTS))) {
    throw new SchemaError(SOURCE, 'Ship24 has no matching shipment history');
  }
  // Ship24 knows the parcel but holds no scan: it has yet to query the
  // carriers (`to_updated`), or it did and they had nothing.
  if (!Array.isArray(data.events) || !data.events.length) {
    if (data.to_updated === true) throw new IndeterminateError(SOURCE, 'Ship24 has not queried the carriers for the shipment yet');
    throw new NoHistoryError(SOURCE, 'Ship24 found the shipment but no scans for it yet');
  }
  // The public frontend renders couriers[].translation.name. Keep names only;
  // website/phone fields and alternate numbers are not needed for discovery.
  const couriers = Array.isArray(data.couriers) ? data.couriers.slice(0, MAX_COURIERS) : [];
  const names = universalCarrierHints(couriers.map((courier) =>
    isRecord(courier) && isRecord(courier.translation) ? courier.translation.name : undefined), number);
  const journey = journeyOf(data, data.events, number, names.reported_carriers, timezone);
  const forwarding = forwardingJob(data.events);
  const numbers = parcelNumbers(data, number);
  const named = data.events.some((raw) => isRecord(raw) && namedNumbers(raw).some((value) => numbers.has(value)));
  const histories = historyZones(data.events, journey);
  const epostFeed = feedStatuses(data.events, EPOST_GLOBAL_FEED);
  const recorders = recorderZones(data.events);
  const label = dpdChinaLabel(data.events, number);
  const readings: Reading[] = [];
  for (const raw of data.events) {
    if (!isRecord(raw)) throw new SchemaError(SOURCE, 'Ship24 returned an invalid event');
    if (anotherShipment(raw, numbers, named)) continue;
    if (headingAlone(raw)) continue;
    // A scan dated without a time (GLS Italy's announcement) has no place
    // among the others; it is left out rather than failing the history.
    if (typeof raw.timestamp === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.timestamp)) continue;
    // datetime can end in Z while still containing the carrier's local time.
    // timestamp carries the real offset (verified against the public web app),
    // except for some carrier legs (Chronopost) that omit it entirely, the
    // feeds that relabel the carrier's wall clock or leave UTC unlabelled, and
    // Swiss Post's relays.
    const feed = feedOf(raw);
    const relayed = swissPostRelayZone(raw, journey);
    const clock = relayed && typeof raw.timestamp === 'string' ? raw.timestamp.replace(EXPLICIT_OFFSET_PATTERN, '') : feedClock(utcClock(raw, label), feed, raw);
    // Some couriers' rows hold their own place after four dashes, which no wording rule reads.
    const status = typeof raw.status === 'string' && raw.status.includes('----') && typeof raw.location === 'string'
      ? withoutOwnPlace(raw.status, raw.location) : raw.status;
    const parsed = localEvent(clock, status, raw.dispatch_code_id === 7 ? 'Delivered' : undefined);
    if (parsed?.stage_source === 'none') Object.assign(parsed, courierReading(raw, parsed.description ?? ''));
    if (!parsed || planned(raw, parsed, now)) continue;
    if (raw === label) Object.assign(parsed, { description: 'Order Created', stage: 'registered', stage_source: 'carrier_map' });
    const location = place(raw.location);
    if (location) parsed.location = location;
    const day = flightDay(raw);
    if (day) {
      const dated: CarrierEvent = { ...parsed, local_time: day };
      delete dated.time;
      readings.push({ event: dated, wall: null, feed, country: null, zone: null });
      continue;
    }
    const wall = typeof parsed.local_time === 'string' ? parsed.local_time : null;
    // Another feed's offset-less scan takes the parcel's named clock at once;
    // a relabelling feed's first borrows from its neighbours (below), and a
    // forwarding job's keeps its wall clock.
    // So does Korea Post's row outside its Korean leg: another post's, or an office's abroad.
    const unnamed = feed || (forwarding && isRecord(raw.courier) && raw.courier.crawler_code === 'mainfreight-tracking')
      || (feedCode(raw) === 'kpost-tracking' && !histories.get(raw));
    // Correos's copy of an origin post's scan takes that post's clock, or keeps its wall clock.
    const sent = wall ? correosOriginCopy(raw, journey) : undefined;
    // A partner's row ePost Global relays after its handover, as ePost Global's adapter reads it: a wall clock, or the
    // zone of a partner it names one for. Read on ePost Global's Californian clock, DPD's depot scans came hours after
    // the check that returned them.
    const epost = wall && epostFeed.length && feedCode(raw) === EPOST_GLOBAL_FEED && typeof raw.status === 'string'
      && !epostGlobalOwnRow(raw.status) ? epostGlobalCopyZone(raw.status, epostFeed) : undefined;
    const placed = !wall || epost === null ? null : epost !== undefined ? carrierZone(epost) : carrierZone(relayed ?? eltaRelayZone(raw)) ?? carrierZone(feed?.clock?.(journey)) ?? carrierZone(histories.get(raw))
      ?? carrierZone(recorders.get(raw))
      ?? (sent !== undefined ? carrierZone(sent) : placedZone(journey, raw, wall, feed)
        ?? (unnamed ? null : carrierZone(scanCourierZone(journey, raw, wall) ?? namedZone(journey, wall, raw))));
    readings.push({ event: parsed, wall, feed, country: feed?.country ?? locationCountry(raw.location), zone: placed?.zone ?? null, basis: placed?.basis,
      upu: isRecord(raw.courier) && raw.courier.crawler_code === UPU_FEED, zulu: zuluWall(raw), stated: feed?.borrowsOffset ? statedOffset(raw) : null,
      courier: isRecord(raw.courier) && typeof raw.courier.crawler_code === 'string' ? raw.courier.crawler_code : undefined });
  }
  // A scan the feed dated without an offset is read on a zone chosen here, which it names.
  const events = readings.map((reading): CarrierEvent => {
    const abroad = zuluAbroad(reading, readings);
    if (abroad) return abroad;
    const { event, wall, feed } = reading;
    const borrowed = reading.zone || !wall || !feed || feed.walls ? null
      : borrowedZone(readings, reading, journey) ?? (feed.borrowsOffset ? borrowedOffset(readings, reading) : null);
    const chosen: Placed | null = reading.zone ? { zone: reading.zone, basis: reading.basis ?? 'carrier' }
      : borrowed ? { zone: borrowed, basis: 'neighbour' } : wall && feed && !feed.walls ? carrierZone(namedZone(journey, wall) ?? feed.own) : null;
    const instant = wall && chosen ? firstOccurrence(DateTime.fromISO(wall, { zone: chosen.zone })) : null;
    if (!instant?.isValid) return event;
    const timed: CarrierEvent = { ...event, time: instant.toUTC().toISO(), time_zone: chosen!.zone, time_zone_basis: chosen!.basis };
    delete timed.local_time;
    return timed;
  });
  const kept = events.filter((_event, index) => !relayedCopy(index, events, readings) && !utcCopy(index, events, readings));
  return { ...result(kept, SOURCE), ...names, ...(journey.destination ? { destination_country: journey.destination } : {}),
    ...listedPartner(data, data.events, number) };
}

/**
 * A browser cannot repair a rate limit or a server outage: keep the original
 * status and Retry-After for the router's backoff instead of asking twice.
 * Nor can it find a parcel the API answered 404 for, show a courier Ship24
 * keeps for subscribers, find scans Ship24 said it has none of or has yet to
 * query the carriers for, or outwait a request that timed out while Ship24
 * queried them: the page asks the same API and shows the same answer.
 */
function browserCanRecover(error: unknown): boolean {
  return !(error instanceof NoHistoryError) && !(error instanceof NotFoundError) && !(error instanceof IndeterminateError)
    && !(error instanceof UpstreamNetworkError && error.cause instanceof DOMException && error.cause.name === 'TimeoutError')
    && !(error instanceof UpstreamHttpError && (error.status === 404 || error.status === 410 || error.status === 429 || error.status >= 500));
}

/**
 * The parcel as the web app shows it: the stored record, refreshed when it
 * says `to_updated`. The refresh is Ship24 querying the carriers again. If it
 * fails or is slow, a stored history stands, as on the website; a record with
 * no scans yet is no answer, so the refresh's failure is.
 *
 * Ship24 answers 404 for some couriers' parcels until the visitor names the
 * courier, as the page's "Add details" dialog does. With the code of the
 * carrier the parcel is filed under, a 404 is asked once more naming it. A
 * 404 to that keeps the first; any other failure, a rate limit included, is
 * the answer.
 */
async function currentParcel(http: Ship24HttpClient, number: string, budgetMs: number, signal?: AbortSignal, courier?: string): Promise<unknown> {
  const deadline = performance.now() + budgetMs;
  const left = () => Math.max(1, Math.floor(deadline - performance.now()));
  const stored = await http.fetch(number, left(), signal).catch((error: unknown) => {
    if (!courier || !(error instanceof UpstreamHttpError) || error.status !== 404 || signal?.aborted || left() < NAMED_COURIER_MIN_MS) throw error;
    return http.fetch(number, left(), signal, courier).catch((named: unknown) => {
      throw named instanceof UpstreamHttpError && named.status === 404 ? error : named;
    });
  });
  const data = isRecord(stored) && isRecord(stored.data) && stored.data.tracking_number === number ? stored.data : null;
  if (data?.to_updated !== true || typeof data._id !== 'string') return stored;
  const scanned = Array.isArray(data.events) && data.events.length > 0;
  try {
    const fresh = await http.refresh(data._id, number, scanned ? Math.min(left(), REFRESH_MS) : left(), signal);
    const current = isRecord(fresh) && isRecord(fresh.data) && fresh.data.tracking_number === number ? fresh.data : null;
    // A refresh that brings back no scans, or an error, does not unsay the stored ones.
    const usable = current && (!scanned || (!current.error && Array.isArray(current.events) && current.events.length > 0));
    return usable ? fresh : stored;
  } catch (error) {
    if (signal?.aborted || !scanned) throw error;
    return stored;
  }
}

export interface Ship24Options extends Omit<UniversalBrowserOptions, 'signal'> {
  /** The signed HTTP client for the direct tier; without one the browser tier runs alone. */
  httpClient?: Ship24HttpClient | null;
  recorder?: StepRecorder;
}

export class Ship24Tracker {
  constructor(readonly options: Ship24Options = {}) {}

  /** `carrier` is the catalog id the parcel is filed under, a hint for the lookup. */
  async fetch(trackingNumber: string, budgetMs?: number, timezone: string | null = null, signal?: AbortSignal,
    carrier: string | null = null): Promise<CarrierResult> {
    const number = numberOf(trackingNumber);
    const timeoutMs = budgetMs ?? this.options.timeoutMs ?? 45_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000) throw new TypeError('Ship24 timeout must be between 1 and 60000 ms');
    const http = this.options.httpClient ?? null;
    const browser = http === null || Boolean(this.options.executablePath);
    const courier = ship24CourierCode(carrier);
    return runSteps({ carrier: SOURCE, budgetMs: timeoutMs, signal, recorder: this.options.recorder }, [
      {
        id: 'direct',
        enabled: http !== null,
        run: async ({ remainingMs, signal }) => ({
          ...parseShip24Response(await currentParcel(http!, number,
            Math.max(remainingMs / 2, remainingMs - DIRECT_MARGIN_MS), signal, courier), number, timezone),
          tracking_source: 'structured-web-response',
        }),
      },
      {
        id: 'browser',
        // Without a Chromium this tier could only replace the direct failure
        // with its own configuration error. Alone, it still runs to report it.
        enabled: browser,
        recovers: browserCanRecover,
        run: async ({ remainingMs, signal }) => ({
          ...await scrapeUniversalPage({ executablePath: this.options.executablePath, timeoutMs: Math.max(1, Math.floor(remainingMs)), signal }, {
            name: SOURCE, url: `https://www.ship24.com/tracking?p=${number}`,
            responseUrl: `https://api.ship24.com/api/parcels/${number}?lang=en`,
          }, (payload) => parseShip24Response(payload, number, timezone)),
          tracking_source: 'browser-session-response',
        }),
      },
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Ship24Tracker({
    httpClient: new Ship24HttpClient(environment.fetcher, environment.userAgent),
    executablePath: environment.browserExecutablePath ?? undefined,
    recorder: environment.recorder,
  });
  return {
    id: SOURCE,
    steps: ['direct', 'browser'],
    track: (input, context) => tracker.fetch(input.number, context?.budgetMs, input.timezone ?? null, context?.signal, input.carrier ?? null),
  };
};
