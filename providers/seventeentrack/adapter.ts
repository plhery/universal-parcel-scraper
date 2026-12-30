
/**
 * 17TRACK (t.17track.net), a universal aggregator with richer China Post history.
 *
 * Transport: the browser service loads the public tracking page and captures
 * the page's own `restapi` response; unsigned direct probes answer HTTP 200
 * with a rejection code instead of history (verified 2026-09-10). The parser
 * keeps only history whose shipment number equals the requested one, and turns
 * the provider's own rejection codes into typed errors so routing can tell a
 * verification wall from an outage.
 */
import { DateTime } from 'luxon';
import type { AdapterFactory } from '../../core/adapter/index.js';
import { carrierDefinition } from '../../core/catalog/definitions.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { ChallengeError, IndeterminateError, InputRequiredError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { canadaProvinceTimeZone, countryCode, countryTimeZone, EXPLICIT_OFFSET_PATTERN, explicitOffsetTime, firstOccurrence } from '../../core/time/index.js';
import type { TrawlClient } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { airportTimeZone, dateLocalClocks, locatePlace, placeTimeZone, type ZoneBasis } from '../../places/index.js';
import { chinaPostOfficeAbroadZone } from '../../carriers/china-post/clock.js';
import { trackingPlace } from '../../places/trackingLocation.js';
import { mainZone } from '../../places/zones.js';
import { chinaPostAcceptedAbroad, chinaPostDestinationRows, chinaPostExportCustomsRows, chinaPostLandings, chinaPostRelayedRow } from '../../carriers/china-post/status.js';
import { chronopostOfficeLabel } from './chronopost.js';
import { agencyIntake, agencyZone, cttSiteZone } from '../../carriers/ctt/clock.js';
import { argentinaInwardZone } from '../../carriers/correo-argentino/clock.js';
import { correosDeMexicoClock } from '../../carriers/correos-de-mexico/clock.js';
import { correosOriginZone } from '../../carriers/correos-spain/clock.js';
import { daiPostRelayZone } from '../../carriers/dai-post/clock.js';
import { DHL_PAKET_ZONE } from '../../carriers/dhl/paket-rows.js';
import { RECIPIENT_ORDER } from '../../carriers/dhl/status.js';
import { piggyPlace } from '../../carriers/piggy-express/place.js';
import { pocztaPolskaPartnerClock } from '../../carriers/poczta-polska/clock.js';
import { japanPostCountryZone } from '../../carriers/japan-post/clock.js';
import { LA_POSTE_COUNTRIES, numberProduct, partnerWall } from '../../carriers/la-poste/clock.js';
import { HYWL_CHINA_ZONE, hywlInChina } from '../../carriers/hywl/clock.js';
import { shouwuCopyAbroad } from '../../carriers/shouwu/parser.js';
import { cneAirportAbroad } from '../../carriers/cne/clock.js';
import { jiayouCopyClocks } from '../../carriers/jiayou/parser.js';
import { isJiayouNotice, jiayouStage } from '../../carriers/jiayou/status.js';
import { firstLineInChina } from '../../carriers/first-line/clock.js';
import { threePeRemark } from '../../carriers/3pe-express/status.js';
import { SEVENTEENFEIA_HOME_ZONE, seventeenFeiaCopyZone } from '../../carriers/17feia/clock.js';
import { quickFortRow } from '../../carriers/quick-fort/row.js';
import { juxiExpressAbroadZone, juxiExpressFeedRows } from '../../carriers/juxi-express/clock.js';
import { jsExpressContradictedRows, jsExpressRowZones } from '../../carriers/js-express/parser.js';
import {
  huahanAbroadZone, huahanLandmarkRelay, huahanPartnerZone, huahanRelayZones, huahanStatedWall, huahanUspsFeed, huahanUspsRow,
} from '../../carriers/huahan/clock.js';
import { placedInIndia } from '../../carriers/shiprocket/clock.js';
import { koreanLeg, officeCountry } from '../../carriers/korea-post/clock.js';
import { POSTNL_DESTINATION_SCAN, POSTNL_UTC_RECORD, postnlCustomsZone, postnlDestinationZone } from '../../carriers/spring-gds/clock.js';
import { swissPostDestinationZone } from '../../carriers/swiss-post/clock.js';
import { uspsPartnerZone, uspsRowZone, uspsScanZone } from '../../carriers/usps/clock.js';
import { jdDomesticSite } from '../../carriers/jd-logistics/wording.js';
import { ytoDescribedPlace, ytoRelayedWording } from '../../carriers/yto/wording.js';
import { brandCarrierForNumber, universalCarrierHints } from '../shared/hints.js';
import { capturedBodies, captureFailure, loadCapture, type CaptureSpec } from '../shared/capture.js';
import { datedScans } from '../shared/dated.js';
import { facilityZone, LatestScan, relaysFacilityClock } from '../shared/facilityClock.js';
import { numberOf, place, result, text, trailingPlace, type UniversalSource } from '../shared/result.js';
import { seventeenTrackCarrierKeys, seventeenTrackKeyCarrier, seventeenTrackLegName } from './carriers.js';
import { genericAcceptances, returnLegsInTransit, seventeenTrackEvent, undatedScan } from './events.js';

const SOURCE: UniversalSource = '17TRACK';
const API_URL = 'https://t.17track.net/track/restapi';
/** Codes the provider returns when it wants an interactive verification. */
const VERIFICATION_CODES = [-11, -13, -14];
const MAX_PROVIDERS = 20;
const MAX_EVENTS = 1000;

/** The provider answered, but its lookup did not produce history for this shipment. */
export class SeventeenTrackLookupError extends TransportError {
  constructor(
    override readonly reason: 'lookup_unavailable' | 'lookup_pending',
    readonly providerCode: number,
    readonly providerMessage?: string,
  ) {
    super(SOURCE, describeLookup(reason, providerCode, providerMessage));
    this.name = 'SeventeenTrackLookupError';
  }
}

/** A matching code-400/null-shipment reply supplies no history, not a network failure or a proven invalid number. */
export class SeventeenTrackNoHistoryError extends NoHistoryError {
  override readonly reason = 'no_history';
  readonly providerCode = 400;

  constructor() {
    super(SOURCE, describeLookup('no_history', 400));
    this.name = 'SeventeenTrackNoHistoryError';
  }
}

/** The provider asked for an interactive verification the unattended lookup cannot pass. */
export class SeventeenTrackVerificationError extends ChallengeError {
  override readonly reason = 'verification_required';

  constructor(readonly providerCode: number, readonly providerMessage?: string) {
    super(SOURCE, describeLookup('verification_required', providerCode, providerMessage));
    this.name = 'SeventeenTrackVerificationError';
  }
}

function describeLookup(reason: string, providerCode: number, providerMessage?: string): string {
  return `${SOURCE}: ${reason} (code ${providerCode}${providerMessage ? `: ${providerMessage}` : ''})`;
}

/**
 * Shipment code 402, the cap 17TRACK puts on one address's USPS lookups. It
 * answered, about no shipment and no other carrier, so it is no outage either:
 * a host that cooled the provider down for it would lose it for every carrier.
 */
export class SeventeenTrackQuotaError extends IndeterminateError {
  override readonly reason = 'usps_quota';
  readonly providerCode = 402;
  constructor() {
    super(SOURCE, '17TRACK has spent its USPS lookups for this address');
    this.name = 'SeventeenTrackQuotaError';
  }
}

/**
 * Shipment code 403: 17TRACK gives a guest no history of the carrier it picked for the number (Royal Mail's, among
 * others), and answers the same however often it is asked. Like a reply without history, it describes the number's
 * carrier: a host that cooled the provider down for it would lose it for every other carrier.
 */
export class SeventeenTrackRefusedCarrierError extends NoHistoryError {
  override readonly reason = 'carrier_refused';
  readonly providerCode = 403;
  constructor() {
    super(SOURCE, describeLookup('carrier_refused', 403));
    this.name = 'SeventeenTrackRefusedCarrierError';
  }
}

/** Structured replies without usable history; polling may still produce a later success. */
export function isSeventeenTrackLookupError(error: unknown): error is SeventeenTrackLookupError | SeventeenTrackNoHistoryError | SeventeenTrackQuotaError
  | SeventeenTrackRefusedCarrierError | SeventeenTrackVerificationError {
  return error instanceof SeventeenTrackLookupError || error instanceof SeventeenTrackNoHistoryError || error instanceof SeventeenTrackQuotaError
    || error instanceof SeventeenTrackRefusedCarrierError || error instanceof SeventeenTrackVerificationError;
}

function lookupError(code: number, providerMessage?: string): Error {
  return VERIFICATION_CODES.includes(code)
    ? new SeventeenTrackVerificationError(code, providerMessage)
    : new SeventeenTrackLookupError('lookup_unavailable', code, providerMessage);
}

/** A scan's clock as the carrier wrote it, without any offset. */
function rawClock(raw: Record<string, unknown>): string | null {
  const clock = isRecord(raw.time_raw) ? raw.time_raw : null;
  return clock && typeof clock.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(clock.date)
    && typeof clock.time === 'string' && /^\d{2}:\d{2}:\d{2}$/.test(clock.time) ? `${clock.date}T${clock.time}` : null;
}

/** A scan's clock as the carrier wrote it, read as UTC only to compare it with another's. */
function wallMillis(raw: Record<string, unknown>): number {
  const wall = rawClock(raw);
  return wall ? Date.parse(`${wall}Z`) : Number.NaN;
}

/** The offset-less clock of a scan whose offset 17TRACK added itself. */
function facilityWall(raw: Record<string, unknown>): string | null {
  return isRecord(raw.time_raw) && raw.time_raw.timezone === null ? rawClock(raw) : null;
}

/** Whether a scan's wall clock, read in `zone`, comes more than five minutes after `now`: the clock is another's. */
function aheadOf(raw: Record<string, unknown>, zone: string, now: DateTime): boolean {
  const wall = facilityWall(raw);
  return wall !== null && firstOccurrence(DateTime.fromISO(wall, { zone })).toMillis() > now.toMillis() + 5 * 60_000;
}

/** The instant 17TRACK's offset gives a scan, as the wall clock of `zone`. */
function zonedWall(raw: Record<string, unknown>, zone: string): string | null {
  const shown = typeof raw.time_iso === 'string' && EXPLICIT_OFFSET_PATTERN.test(raw.time_iso) ? DateTime.fromISO(raw.time_iso, { setZone: true }) : null;
  return shown?.isValid ? shown.setZone(zone).toFormat("yyyy-MM-dd'T'HH:mm:ss") : null;
}

/**
 * 17TRACK labels such a clock with a zone it gives the carrier, at that zone's
 * offset on the day it looks rather than on the scan's: after October's change
 * it put +01:00 on BRT's July scans and on DPD Germany's and Correos Spain's
 * September scans, which it had labelled +02:00 in summer (checked 2026-10-25).
 * The zone is the leg's country's when that keeps one clock, but GLS's: 17TRACK
 * names Great Britain for GLS and labels its scans on Central European time.
 */
const LABEL_ZONES: Record<number, string> = { 100005: 'Europe/Berlin' };

function labelZone(provider: Record<string, unknown>): string | null {
  return typeof provider.key === 'number' && Object.hasOwn(LABEL_ZONES, provider.key)
    ? LABEL_ZONES[provider.key]! : countryTimeZone(provider.country);
}

/**
 * `zone` when 17TRACK labelled the scan's clock with the zone's offset `now`
 * and the scan's own date keeps another, so it is read on that zone's clock at
 * its own date. A label the zone does not keep now is someone else's and stays.
 */
function seasonZone(raw: Record<string, unknown>, zone: string | null, now: DateTime): string | null {
  const wall = facilityWall(raw);
  if (!wall || !zone || typeof raw.time_iso !== 'string') return null;
  const shown = DateTime.fromISO(raw.time_iso, { setZone: true });
  const own = firstOccurrence(DateTime.fromISO(wall, { zone }));
  return shown.isValid && own.isValid && shown.toFormat("yyyy-MM-dd'T'HH:mm:ss") === wall
    && shown.offset === now.setZone(zone).offset && shown.offset !== own.offset ? zone : null;
}

/**
 * 17TRACK's carrier 100016, Asendia USA, relays A1's tracking: A1 dates every
 * scan in UTC, its partners' too. A Swiss Post scan at 18:20 +02:00 is A1's
 * 16:20, a German delivery round 09:07 local is its 07:07. 17TRACK labels
 * those digits with US Eastern time (checked 2026-10-10). So it does with the
 * rows of 100262, Straightship, whose own page states its digits in UTC.
 */
function relaysUtcClock(key: unknown): boolean {
  return key === 100016 || key === 100262;
}

/**
 * 17TRACK's carrier 19031, Correo El Salvador, relays Correos de El Salvador's
 * tracker, which dates its own scans in UTC and keeps the origin post's, which
 * it receives by EDI and marks outbound, at that office's wall clock: its
 * arrival in San Salvador at 21:30:17 is UPU's 15:30 local, and its copy of
 * Swiss Post's departure from Geneva keeps Geneva's 12:20. 17TRACK labels them
 * all with -05:00 (checked 2026-10-11). The copies are read on the clock of
 * the origin an S10 suffix names; from a country on several clocks they keep
 * 17TRACK's reading, the last guess.
 */
const CORREO_EL_SALVADOR = 19031;
/** The origin post's scans, in Correos de El Salvador's words: "(salida)", "(recibido por EDI)". */
const OUTBOUND = /\((?:salida|recibido por EDI)\)$/i;

/**
 * 17TRACK's carrier 19181, Correos Spain, shows Correos's wall clocks, worded
 * "PHASE, summary, details", and puts Madrid's offset on them. On an item from
 * abroad, Correos lists the origin post's scans at that post's wall clock
 * (carriers/correos-spain/clock.ts): they are read on the clock of the country
 * the S10 code's suffix names, as Correos's adapter reads them, and from a
 * country on several clocks they keep their wall clock.
 */
const CORREOS_SPAIN = 19181;

/**
 * 17TRACK's carrier 16101, CTT, shows CTT's wall clocks and puts Portugal's
 * offset on them. A CTT Express agency's scan in Spain, and the acceptance CTT
 * records with no place as the agency takes the parcel in, came on Lisbon's
 * clock, an hour after CTT's own tracker dates them on Madrid's. A row is read
 * on the clock its place names, as CTT's adapter reads it (carriers/ctt/clock.ts).
 */
const CTT = 16101;

/**
 * 17TRACK's carrier 100149, SkyPostal, shows SkyPostal's wall clocks under the
 * offset of the country each row names. The flight, the landing and the customs
 * entry stand on Miami's clock, as its adapter reads them
 * (carriers/skypostal/parser.ts): under Brazil's offset a flight of eight hours
 * landed after six. The airline's hand-over, the release, SkyPostal's hand-over
 * and the delivering partner's rows are on their country's.
 */
const SKYPOSTAL = 100149;
const SKYPOSTAL_LINE = /^(?:FLIGHT DEPARTED|ARRIVED IN (?:TRANSIT )?COUNTRY|(?:PRE )?CUSTOMS ENTRY)$/;

/**
 * The rows of SkyPostal's leg that stand on Miami's clock. Where the airport's
 * operator tells the airline's hand-over, the customs entry is the operator's
 * too, on the airport's clock.
 */
function skypostalSteps(rows: readonly unknown[]): boolean[] {
  const wordings = rows.map((raw) => (isRecord(raw) ? text(raw.description).trim().toUpperCase() : ''));
  const operated = wordings.includes('DELIVERED FROM AIRLINE TO OPERATOR');
  return wordings.map((wording) => SKYPOSTAL_LINE.test(wording) && !(operated && wording === 'CUSTOMS ENTRY'));
}

/**
 * 17TRACK's carrier 19251, Swiss Post, whose leg relays the destination post's
 * scans as Swiss Post does (carriers/swiss-post/clock.ts).
 */
const SWISS_POST = 19251;

/**
 * 17TRACK's carrier 6051, La Poste, shows La Poste's feed with its offsets. A
 * partner post's scan abroad carries that office's wall clock under Paris's
 * offset on a Colissimo parcel, and read as UTC on Paris's clock on a tracked
 * letter (`numberProduct`): the deposit of a letter from China came 8 hours
 * after China Post's acceptance of it, and a parcel's 6. It is read in the
 * country's zone, as La Poste's adapter reads it
 * ([clock.ts](../../carriers/la-poste/clock.ts)), or kept as a wall clock where
 * the country has several.
 */
const LA_POSTE = 6051;

/**
 * 17TRACK's carrier 100662, Shiprocket, shows the wall clocks of its rows,
 * India's for those of the hubs in India, and 17TRACK labels them with US
 * Eastern time: each Delhi hub scan came with the clock Shiprocket's own page
 * shows on India's time, under -04:00, so nine and a half hours late. A row
 * placed in India is read on India's clock. Any other keeps its wall clock,
 * as Shiprocket's adapter keeps a row abroad's or a partner's.
 */
const SHIPROCKET = 100662;

/**
 * 17TRACK's carrier 192109, Huiyi Logistics, keeps the "+00:00" of its rows,
 * whose digits are the line's wall clocks. Read as labeled, most of its rows
 * in China fell between midnight and 06:00 there; on Beijing's clock all fell
 * in the day (checked 2026-10-21). A row placed in China or Hong Kong is read on
 * Beijing's clock, as Huiyi Logistics' adapter reads it; any other keeps its
 * wall clock, as that adapter keeps it. An Italian dispatch scan came with
 * the line's own wall clock under "+00:00", so read as labeled it stood two
 * hours from the line's copy of the same scan (checked 2026-10-25).
 */
const HYWL = 192109;

/**
 * 17TRACK's carrier 190384, Juxi Express (SHJX), whose leg relays the scans of the carrier that
 * delivers the parcel abroad at each facility's wall clock, and 17TRACK labels them +08:00. A row
 * placed abroad is read on its place's clock (`juxiExpressAbroadZone`), or keeps its wall clock in
 * a country of several; Juxi's own rows keep 17TRACK's reading. A history that relays the delivering
 * carrier's own feed gives that feed's rows at their instant (`juxiExpressFeedRows`): they keep it,
 * on their place's clock.
 */
const JUXI_EXPRESS = 190384;

/**
 * 17TRACK's carrier 190199, JS Express, whose rows keep the offset JS Express states: its copy of USPS's feed to the
 * second is on UTC under the destination's offset, so read, USPS's scans came five hours late, after 17TRACK relayed
 * them. Its rows are read on the clocks JS Express's adapter reads them on (`jsExpressRowZones`), without the steps that
 * adapter leaves out (`jsExpressContradictedRows`).
 */
const JS_EXPRESS = 190199;

/** An airport's code as a row's whole place. GOFO's sites have codes of three letters that are no airport's. */
const AIRPORT_CODE = /^[A-Z]{3}$/;
const GOFO_ROW = /\bGOFO\b/i;

/** Whether a scan's digits are labelled with a zone's summer offset on a date when the zone keeps its winter one. */
function summerLabel(raw: Record<string, unknown>, wall: string, zone: string): boolean {
  const shown = typeof raw.time_iso === 'string' && EXPLICIT_OFFSET_PATTERN.test(raw.time_iso) ? DateTime.fromISO(raw.time_iso, { setZone: true }) : null;
  const own = firstOccurrence(DateTime.fromISO(wall, { zone }));
  return Boolean(shown?.isValid) && own.isValid && shown!.toFormat("yyyy-MM-dd'T'HH:mm:ss") === wall && shown!.offset > own.offset
    && shown!.offset === Math.max(own.set({ month: 1 }).offset, own.set({ month: 7 }).offset);
}

/**
 * The clock of the airport a row names, when the offset beside it is not that airport's. JS Express states an airport's
 * summer offset all year ("JFK" at -04:00 in December) and another city's at Singapore, and its own adapter reads such a
 * row on the airport's clock. Any other leg's row at an airport does so where its label is the airport's summer offset in
 * winter, and so does JS Express's at a town: Canada Post gives the same second on Toronto's winter clock. JS Express's row
 * at "US" alone, -04:00 in December too, is on New York's.
 */
function outOfSeasonZone(raw: Record<string, unknown>, jsExpress: boolean): string | null {
  const wall = rawClock(raw);
  const location = text(raw.location).trim();
  if (!wall || !location) return null;
  const code = AIRPORT_CODE.test(location);
  if (!code && !jsExpress) return null;
  const town = code ? null : locatePlace(location);
  const zone = code ? airportTimeZone(location) : town?.precision === 'city' ? placeTimeZone(town)
    : countryCode(location) === 'US' ? 'America/New_York' : null;
  if (!zone) return null;
  return (jsExpress && code && !GOFO_ROW.test(text(raw.description))) || summerLabel(raw, wall, zone) ? zone : null;
}

/**
 * 17TRACK's carrier 190003, HuaHan Logistics, relays the scans of the carrier that delivers the
 * parcel abroad at each facility's wall clock, and 17TRACK labels them +08:00, as it does Juxi
 * Express's: so read, an American courier's scans came half a day before the line's own rows of
 * them. A row placed abroad is read on its place's clock (`huahanAbroadZone`), or keeps its wall
 * clock in a country of several; HuaHan's own rows keep 17TRACK's reading, its arrival at the
 * destination airport too, which it writes on Beijing's clock. A USPS sentence row
 * comes on Beijing's clock instead, and takes the clock its wording states (`huahanStatedWall`);
 * USPS's other rows in a history relaying its feed keep 17TRACK's instant (`huahanUspsRow`).
 * CTT Express's notice of the parcel coming, which HuaHan relays without a place, keeps Madrid's
 * clock, as HuaHan's adapter reads it (`huahanPartnerZone`): on 17TRACK's label it came seven hours early.
 * So do the delivering carrier's rows after the hand-off that name no place: they are on the
 * destination's clock where it keeps one (`huahanRelayZones`), as HuaHan's adapter and Ship24 read
 * them. A Dutch sorting centre's scan at 23:30 came seven hours before HuaHan's own copy of it.
 */
const HUAHAN = 190003;

/**
 * 17TRACK's carrier 191047, 1ST, FIRST LINE's group, dates the line's rows in China and Hong Kong
 * on Beijing's clock, to the second, and relays the destination's rows at their wall clocks under
 * the same +08:00: so read, an arrival at a Paris airport came seven hours early, before the customs
 * scans that follow it. A row placed outside China and Hong Kong keeps its wall clock, as FIRST
 * LINE's adapter keeps it; the line's own rows keep 17TRACK's reading. So do 3PE Express's agents'
 * remarks in Chinese at "US", typed in China, as 3PE's adapter reads them (`threePeRemark`).
 */
const FIRST_LINE = 191047;

/**
 * 17TRACK's carrier 191596, OCK, whose tracker runs FIRST LINE's software, dates the rows in China on Beijing's clock and
 * the destination's wall clocks as UTC: so read, a flight's departure from Korea came three hours after its landing in the
 * United States. Its rows are read as FIRST LINE's, a row placed outside China keeping its wall clock as OCK's adapter keeps it.
 */
const OCK = 191596;

/**
 * 17TRACK's carrier 190208, CNE, labels every row with Beijing's +08:00, the import airport's included, which CNE writes on
 * the airport's clock: so read, the scans at Amsterdam came seven hours early. Such a row keeps its wall clock, as CNE's
 * adapter keeps it; the others keep 17TRACK's reading.
 */
const CNE = 190208;

/**
 * 17TRACK's carrier 190274, JiaYou Express, labels every row with Beijing's +08:00, those in Canada included: so read,
 * UniUni's scans came fifteen hours early. The rows are read on the clocks JiaYou's adapter reads them on
 * (`jiayouCopyClocks`), and take the stage of JiaYou's own map: the border's approval of the data comes before the flight.
 */
const JIAYOU = 190274;

/**
 * 17TRACK's carrier 191030, Suhu supply chain, labels every row with Beijing's +08:00, the destination's included:
 * so read, the Amsterdam scans came seven hours early. As Suhu's own adapter reads them, a row placed outside China
 * keeps its wall clock, a row without a place takes the clock Suhu's answer is dated on (`suhuClocks`), and a row in
 * China keeps 17TRACK's reading.
 */
const SUHU = 191030;

/**
 * 17TRACK's carrier 190436, SWE, is Shouwu International, whose back office reads every scan's wall clock on Beijing
 * time. 17TRACK shows the epoch so made under +08:00: read as labeled, a landing at Amsterdam at 07:41 came four hours
 * after the departure from Shanghai. As Shouwu's adapter reads them, a row placed abroad keeps its wall clock
 * (`shouwuCopyAbroad`), and any other keeps 17TRACK's reading.
 */
const SHOUWU = 190436;
const SUHU_HOME_ZONE = 'Asia/Shanghai';
const SUHU_CHINA = /\bchina\b|^cn$/i;

/**
 * 17TRACK's carrier 100790, DAI Post, shows the tracker's clocks, each the
 * scan's local time without an offset, and 17TRACK puts one offset on all of
 * them: a parcel from London came with +01:00 on its Singapore and Brisbane
 * scans too, 7 and 9 hours late (checked 2026-10-21). A scan is read as DAI
 * Post's adapter reads it, in its country's zone where that keeps one clock
 * (carriers/dai-post/clock.ts). One it cannot place, in Australia or the US,
 * is counted, not dated, as DHL Express's are.
 */
const DAI_POST = 100790;

/**
 * 17TRACK's carrier 101309, Quick Rabbit, shows the clocks Quick Rabbit's page shows, Madrid's,
 * and labels them -04:00: a delivery the page shows at 23:07 came as 23:07-04:00, five hours
 * late. Its rows are read on Madrid's clock, as Quick Rabbit's adapter reads them.
 */
const QUICK_RABBIT = 101309;

/**
 * 17TRACK's carrier 100218, Venipak, shows the wall clocks of Venipak's page, those of the Baltic countries it delivers in,
 * and labels them +01:00 in winter: read as labeled, its scans came an hour late. Its rows are read on Vilnius's clock,
 * which Riga and Tallinn keep too.
 */
const VENIPAK = 100218;

/**
 * 17TRACK's carrier 101108, DPD Group, shows DPD Germany's wall clocks (`time_raw` has no zone) and labels them +00:00:
 * DPD's data centre booked a parcel's order and its goods issue an hour after DPD Germany's own rows of them. A row is
 * read on the clock of the country its place ends with, and one that names none, as the data centre's, on Germany's.
 */
const DPD_GROUP = 101108;

/** The clock of a DPD Group row, and how it was chosen. */
function dpdGroupClock(location: unknown): Placed {
  const country = countryCode(/ ([A-Z]{2})$/.exec(text(location).trim())?.[1]);
  const zone = country && mainZone(country);
  return zone ? { zone, basis: 'place' } : { zone: 'Europe/Berlin', basis: 'carrier' };
}

/**
 * 17TRACK's carrier 21051, USPS, shows USPS's wall clocks, each the scanning
 * facility's. A row given to the second can name USPS's zone in `time_raw`,
 * and keeps it. A row given to the minute has no zone, and 17TRACK puts on it
 * an offset it guesses from the scan's state: Arizona's came right, but a distribution center in
 * Indiana, on Eastern time, came under -05:00, an hour late against USPS's own
 * page (checked 2026-10-22). A row whose place names its state, or gives a ZIP
 * code, is read in that state's zone, as USPS's adapter reads it
 * (carriers/usps/clock.ts). A row with no place, such as "In Transit, Arriving
 * On Time", or with the country alone, as 17TRACK labels some, gives no state
 * to guess from: it keeps USPS's wall clock as its local time, as USPS's
 * adapter gives it, so both copies are dated alike. A place that names neither
 * is read on the clock of a town the gazetteer finds in it, as USPS's own copy
 * is dated: 17TRACK labels "SOUTH HOUSTON PROCESSING CENTER", on Central time,
 * with Eastern time. A place the gazetteer does not find either keeps 17TRACK's
 * reading, the last guess. A label row its facility's zone dates after the read
 * when UTC does not is on UTC, as USPS's adapter reads it.
 * A step USPS dates by its day alone, such as a label printed at a post office,
 * comes at midnight under 17TRACK's offset; it keeps its day, as on USPS's page.
 * A row placed abroad (`uspsPlaceZone`) is read on that country's clock.
 */
const USPS = 21051;
const USPS_UNPLACED = /^(?:|US|USA|United States)$/i;

/**
 * The clock of a USPS row whose place names no state, as USPS's adapter and the clock step read it. In
 * the US, that of the town or state the gazetteer finds. Abroad, a town's, or the country's where it keeps
 * one ("CHINA"), and null, for a wall clock, in a country of several: 17TRACK puts its US offset on such a
 * row too, which dated an origin post's acceptance in China half a day late. USPS's "JAMAICA" alone is its
 * service centre at JFK, on a parcel not bound for Jamaica. Undefined for the US named alone or at a place
 * the reader does not find.
 */
function uspsPlaceZone(location: string, destination: string | null): string | null | undefined {
  const found = location ? locatePlace(location, { countries: [destination ?? 'US'], carriers: ['usps'] }) : null;
  if (!found) return undefined;
  if (found.country === 'US') return found.precision === 'city' || found.region ? placeTimeZone(found) ?? undefined : undefined;
  return found.precision === 'country' ? uspsScanZone(location) ?? countryTimeZone(found.country) : placeTimeZone(found);
}
/** 17TRACK's carrier 11051, ePOST: Korea Post's leg. */
const KOREA_POST = 11051;

/**
 * Korea Post's copy of the destination post's scan on an item Korea sends, after the item leaves Korea
 * (`koreanLeg`): that post's wall clock, which 17TRACK labels with Korea's +09:00. The arrival at New Jersey's
 * office of exchange (USJECS) at 08:06 showed fourteen hours before Korea Post's own row of it and USPS's. Such a
 * scan is read on its town's clock, else on the clock of the country its office's code or its place names, else
 * the recipient's; a country of several clocks lends the one most of its people keep, as Korea Post's own copy is
 * dated (places/clocks.ts).
 */
function koreaPostAbroadZone(location: string, bound: string | null): Placed | null {
  const office = officeCountry(location);
  const found = !office && location.trim() ? locatePlace(location, bound ? { countries: [bound] } : {}) : null;
  if (found && (found.precision === 'city' || found.region)) {
    const zone = placeTimeZone(found);
    if (zone) return { zone, basis: 'place' };
  }
  const placed = office ?? found?.country ?? null;
  const country = placed ?? bound;
  if (!country) return null;
  const zone = countryTimeZone(country);
  if (zone) return { zone, basis: placed ? 'place' : 'destination' };
  const main = mainZone(country);
  return main ? { zone: main, basis: 'destination' } : null;
}

/**
 * BRT's page gives its "FOR DELIVERY" round a date and no time, and 17TRACK's carrier 199997
 * shows it at midnight with an offset of its own: it keeps its day.
 */
const BRT = 199997;
const BRT_ROUND = /^for\s+delivery$/i;
/**
 * FedEx sends its pickup with a midnight time and no offset, and its adapter keeps that day alone;
 * 17TRACK's carrier 100003 shows it at midnight under an offset of its own: it keeps its day too.
 */
const FEDEX = 100003;
const FEDEX_PICKUP = /^picked\s+up$/i;
/**
 * DHL eCommerce US's Webtrack adds an EN ROUTE row without a place, stamped with each request,
 * which its adapter skips: it echoes the status. 17TRACK relays one each time it asks again.
 */
const DHL_ECOMMERCE_US = 7047;
const DHL_ECOMMERCE_EN_ROUTE = /^en\s+route$/i;

/** The day of a row 17TRACK shows at midnight, or without a clock, under an offset of its own. */
function dayAlone(raw: Record<string, unknown>): string | null {
  const clock = isRecord(raw.time_raw) ? raw.time_raw : null;
  if (!clock || clock.timezone !== null || typeof clock.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(clock.date)) return null;
  return clock.time == null || clock.time === '00:00:00' ? clock.date : null;
}

/**
 * The day of a row the carrier dates by its day alone, on any leg: its raw clock has a date and
 * no time, which 17TRACK still shows at midnight; or it is the sender's information
 * (`InfoReceived`) at midnight, as Swiss Post's "Creation date" and GLS Italy's
 * "created by the sender" come, which GLS Italy's own page dates by its day.
 */
function undatedClock(raw: Record<string, unknown>): string | null {
  const clock = isRecord(raw.time_raw) ? raw.time_raw : null;
  if (!clock || typeof clock.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(clock.date)) return null;
  if (clock.time == null || clock.time === '') return clock.date;
  return clock.time === '00:00:00' && raw.sub_status === 'InfoReceived' ? clock.date : null;
}

/**
 * 17TRACK's carrier 3101, Correos de Chile, shows Correos de Chile's wall
 * clocks (`time_raw` has no zone) and labels them -04:00, Chile's offset
 * outside summer time, in summer too: a scan Correos de Chile's page shows at
 * 10:43 on 11 September came as 10:43-04:00, an hour after Correios Brazil's
 * copy of it at 10:43-03:00 (checked 2026-10-22). A row is read on Santiago's
 * clock, the catalog's for Correos de Chile, unless its place names a country
 * on one clock.
 */
const CORREOS_CHILE = 3101;

/**
 * 17TRACK's carrier 191915, Anjun Express, shows Anjun Express's wall clocks (`time_raw` has no
 * zone) and labels them -04:00: a scan Anjun Express's own service dates 21:09:46 at a sorting
 * centre in Goiás came as 21:09:46-04:00, an hour after Brasília's clock, which Goiás keeps
 * (checked 2026-11-13). A row is read on the clock of the place it names ("Town / UF"); one whose
 * place is not found keeps its wall clock in `local_time`, as Anjun's adapter gives every scan.
 */
const ANJUN_EXPRESS = 191915;
function anjunExpressZone(location: string): string | null {
  const place = location ? locatePlace(location, { countries: ['BR'], carriers: ['anjun'] }) : null;
  return place ? placeTimeZone(place) : null;
}

/**
 * 17TRACK's carrier 100864, Neighbour Express, shows Neighbour Express's wall clocks (`time_raw` has no zone)
 * and labels them +00:00: a scan Neighbour Express's own service dates 13:20:24 at UTC-05:00 in Ontario came as
 * 13:20:24+00:00, five hours early. A row is read on the clock of the province its place names
 * ("Canada/ON/Town"); one whose place names none keeps its wall clock in `local_time`.
 */
const NEIGHBOUR_EXPRESS = 100864;
function neighbourExpressZone(location: string): string | null {
  for (const part of location.split('/')) {
    const zone = canadaProvinceTimeZone(part);
    if (zone) return zone;
  }
  return null;
}

/**
 * 17TRACK's carrier 100042, Purolator, shows Purolator's wall clocks (`time_raw` has no zone) and labels
 * them all -06:00: so read, every scan in Ontario came an hour after Purolator's own row of it, to the second.
 * A row is read on the clock of the town or province its place names ("TORONTO, ON, CA"); one that names none
 * ("PUROLATOR, CA") keeps its wall clock in `local_time`, as Purolator's adapter gives every scan.
 */
const PUROLATOR = 100042;
function purolatorZone(location: string): string | null {
  const place = location ? locatePlace(location, { countries: ['CA'], carriers: ['purolator'] }) : null;
  return place && (place.precision === 'city' || place.region) ? placeTimeZone(place) : null;
}

/**
 * 17TRACK's carrier 191193, Alibaba.com Logistics, shows each row's wall clock where it happened (`time_raw` has no
 * zone) and labels them all +08:00: its copies of La Poste's scans, placed at "FR" or at La Poste's office, came seven
 * hours before La Poste's own rows of them, which show the same digits, to the second, on France's clock. A row placed
 * abroad is read on that place's clock, or keeps its wall clock in a country of several. The hand-over to the main line
 * names the destination's country days before the flight, and is the warehouse's in China. Undefined for that row and
 * any other, which 17TRACK's label dates right. `bound` is the country the leg's own rows name abroad.
 */
const ALIBABA_COM = 191193;
const ALIBABA_CHINA = new Set(['CN', 'HK', 'MO', 'TW']);
const ALIBABA_MAIN_LINE = /^line[ _]deliver(?:y)?[ _]main ?line[ _]success$/i;
function alibabaAbroadZone(location: string, wording: string, bound: string | null): string | null | undefined {
  if (!location.trim() || ALIBABA_MAIN_LINE.test(wording.trim())) return undefined;
  const country = countryCode(location) ?? null;
  const found = country ? null : locatePlace(location, { countries: bound ? [bound] : [] });
  const abroad = country ?? found?.country ?? null;
  if (!abroad || ALIBABA_CHINA.has(abroad)) return undefined;
  return found ? placeTimeZone(found) : countryTimeZone(abroad);
}

/**
 * 17TRACK's carrier 13141, Mexico Post, reads the digits Correos de México's tracker shows as UTC:
 * `time_utc` keeps them, and `time_raw` and `time_iso` show them six hours earlier under -06:00, so
 * that offices received items in the small hours, six hours before the tracker's own rows of them.
 * A row is read from `time_utc`'s digits on the clock Correos de México's adapter reads its tracker
 * on (`correosDeMexicoClock`), or keeps them in `local_time`. Undefined for a row without them.
 */
const MEXICO_POST = 13141;
const UTC_DIGITS = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?Z$/;
function mexicoPostClock(raw: Record<string, unknown>, colombianRoute: boolean): { wall: string; zone: string | null } | undefined {
  const shown = typeof raw.time_utc === 'string' && isRecord(raw.time_raw) && raw.time_raw.timezone === null
    ? UTC_DIGITS.exec(raw.time_utc)?.[1] : undefined;
  if (!shown) return undefined;
  return correosDeMexicoClock(text(raw.location), shown, text(raw.description), colombianRoute) ?? { wall: shown, zone: null };
}

/**
 * 17TRACK's carrier 2151, Correios Brazil, places the sending post's posting and its office of
 * exchange in that post's country ("CN"), and shows that post's wall clock under Brasília's -03:00:
 * so read, Correios's copy of China Post's acceptance came eleven hours after China Post's own. A row
 * placed in a country abroad is read on that country's clock, or keeps its wall clock in a country of
 * several, as Correios's adapter reads those rows. Undefined for any other row.
 */
const CORREIOS_BRAZIL = 2151;
function correiosAbroadZone(location: string): string | null | undefined {
  const country = countryCode(location);
  return country && country !== 'BR' ? countryTimeZone(country) : undefined;
}

/**
 * 17TRACK's carriers 14041 and 14044, PostNL and PostNL International Mail, show PostNL's digits and label them
 * with Amsterdam's offset. PostNL keeps its label record without a place and its customs stamps on UTC, as the
 * other providers' copies read them (carriers/spring-gds/clock.ts): read on Amsterdam's clock, a customs
 * clearance came an hour before PostNL's own row. Those rows are read on UTC, but for the customs stamps PostNL
 * writes on Amsterdam's clock (`postnlCustomsZone`). Its copies of the destination post's
 * arrival and customs scans show that post's wall clock, and are read on the destination's clock as PostNL's own
 * adapter reads them: read on Amsterdam's clock, Russian Post's arrival came two hours late.
 */
const POSTNL_KEYS = new Set<unknown>([14041, 14044]);
function postnlUtcRecord(raw: Record<string, unknown>): boolean {
  const wording = text(raw.description).trim();
  return postnlCustomsZone(wording, raw.time_iso) === 'UTC' || (!text(raw.location).trim() && POSTNL_UTC_RECORD.test(wording));
}

/**
 * 17TRACK's carrier 100006, Aramex, shows the digits Aramex's portal shows at the scan's place, its local wall
 * clock, and labels them all with the Emirates' +04:00: so read, a collection in South Africa came two hours
 * before its local time. A row placed in a country on one clock is read on that clock, as Aramex's adapter keeps
 * the portal's local times; any other keeps 17TRACK's reading.
 */
const ARAMEX = 100006;

/**
 * 17TRACK's carrier 7041, DHL Paket, shows DHL's digits under Germany's offset. A scan DHL places in another
 * country, its own or a partner post's, shows that country's wall clock under Germany's offset, as the partners'
 * copies of the same scans show, and the [DHL adapter](../../carriers/dhl/README.md) reads it on that country's
 * clock: on Berlin's, a row in a country an hour behind came an hour early. A row placed by such a country alone,
 * as DHL places it, labelled with Germany's offset at its date or with the one 17TRACK puts on it on the day it
 * looks, is read on that country's clock, or keeps its wall clock in a country of several. The recipient's order
 * for the delivery names the address's country, but DHL logs it in Germany (`RECIPIENT_ORDER`): it keeps
 * 17TRACK's reading, as a row under any other offset does. Undefined for a row that keeps 17TRACK's reading.
 */
const DHL_PAKET = 7041;
function dhlPaketAbroadZone(raw: Record<string, unknown>, now: DateTime): string | null | undefined {
  const wall = rawClock(raw);
  const country = countryCode(text(raw.location));
  if (!wall || !country || country === 'DE' || RECIPIENT_ORDER.test(text(raw.description))) return undefined;
  const shown = typeof raw.time_iso === 'string' && EXPLICIT_OFFSET_PATTERN.test(raw.time_iso) ? DateTime.fromISO(raw.time_iso, { setZone: true }) : null;
  if (!shown?.isValid || shown.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== wall) return undefined;
  const germany = shown.offset === shown.setZone(DHL_PAKET_ZONE).offset
    || (facilityWall(raw) !== null && shown.offset === now.setZone(DHL_PAKET_ZONE).offset);
  return germany ? countryTimeZone(country) : undefined;
}

/**
 * 17TRACK's carrier 100402, J&T Express in Saudi Arabia. J&T's tracker gives its scans in the zone the request names
 * (carriers/j-and-t-middle-east/README.md): 17TRACK shows them on Beijing's clock and labels the digits +03:00, so each
 * came five hours after J&T's own row of it, to the second. Such a row's clock in Riyadh, or null for a row under
 * another label, which keeps 17TRACK's reading.
 */
const J_AND_T_SAUDI = 100402;
const RIYADH = 'Asia/Riyadh';
function jAndTSaudiWall(raw: Record<string, unknown>): string | null {
  const wall = rawClock(raw);
  return wall && raw.time_iso === `${wall}+03:00`
    ? firstOccurrence(DateTime.fromISO(wall, { zone: 'Asia/Shanghai' })).setZone(RIYADH).toFormat("yyyy-MM-dd'T'HH:mm:ss") : null;
}

/**
 * 17TRACK's carrier 190744, Lightning Monkey (SDH Express), shows the platform's rows on Beijing's clock, those
 * at an American airport too, and labels them +08:00. A row it relays from the delivering carrier at a town with
 * its state ("Example City, NJ 7001") keeps that town's wall clock: read on Beijing's, SpeedX's label came
 * thirteen hours before SpeedX's own. Such a row is read on its state's clock.
 */
const SDH_EXPRESS = 190744;
const US_TOWN = /^[^,]+,\s*[A-Z]{2}(?:\s+\d{3,5}(?:-\d{4})?)?$/;
function sdhTownZone(location: string): string | null {
  return US_TOWN.test(location.trim()) ? uspsScanZone(location.trim()) : null;
}

/**
 * 17TRACK's carrier 100425, Piggy Express, shows the wall clocks of its facilities, which state no zone, and labels them
 * +08:00: a delivery of the afternoon came in the night before it. A row keeps its wall clock and takes the place its
 * adapter writes, "SAMPLE CITY, DE, US" for "DE,SAMPLE CITY,00000": "DE" alone would be Germany.
 */
const PIGGY_EXPRESS = 100425;

/**
 * 17TRACK's carrier 191621, Rongding (RUNDING), relays USPS's scans placed with the country after them ("EXAMPLE CITY CA
 * DISTRIBUTION CENTER,US", "EXAMPLE CITY,IL,00000,US") at USPS's wall clock, and labels them with the line's +08:00: an
 * arrival at a Denver facility came fifteen hours before USPS's own row of it. Such a row is read as USPS's own copy is,
 * on its state's clock or the clock of the town the gazetteer finds. The line's own rows, placed "US" alone, keep
 * 17TRACK's reading, as Rongding's adapter keeps their +08:00.
 */
const RONGDING = 191621;
function rongdingUspsZone(location: string): string | null {
  const place = /^(.*\S),\s*US$/.exec(location.trim())?.[1] ?? '';
  return place ? uspsScanZone(place) ?? uspsPlaceZone(place, 'US') ?? null : null;
}

/** The recipient's or the sender's country, the only field of the address read. */
function recipientCountry(shipment: Record<string, unknown>, address = 'recipient_address'): string | null {
  const country = isRecord(shipment.shipping_info) && isRecord(shipment.shipping_info[address])
    ? shipment.shipping_info[address].country : null;
  return typeof country === 'string' && /^[A-Z]{2}$/.test(country) ? country : null;
}

/**
 * 17TRACK's carrier 16081, Poland Post, shows Poczta Polska's wall clocks (`time_raw` has no zone)
 * and labels them with Poland's offset on the day it looks: after October's change it put +01:00 on
 * July scans, so a departure from Poland at 10:02 came an hour late (checked 2026-10-25). A row is
 * read on Warsaw's clock at its own date. A row after the departure from Poland is a partner post's
 * scan the tracker relays on its own clock: it is read in the recipient country's zone, as Poczta
 * Polska's adapter reads it (carriers/poczta-polska/parser.ts), where 17TRACK names a country on one
 * clock, and otherwise keeps 17TRACK's reading. On an item another country's post numbered, the rows
 * without a place before the arrival in Poland are that post's, on its clock: China's posting came
 * seven hours after China Post's own row of it.
 */
const POLAND_POST = 16081;
const POLISH_INWARD = /^arrival at inward office of exchange\b/i;

/** The wall clock of the first scan in Poland on Poland Post's leg of an item from abroad, or '' without one. */
function polishArrival(events: unknown[]): string {
  return events.reduce<string>((first, raw) => {
    const clock = isRecord(raw) && (text(raw.location).trim() || POLISH_INWARD.test(text(raw.description).trim())) ? rawClock(raw) ?? '' : '';
    return clock && (!first || clock < first) ? clock : first;
  }, '');
}
const POLISH_DEPARTURE = /^departure from poland\b/i;

/** The wall clock of the latest departure from Poland on Poland Post's leg, or '' without one. */
function polishDeparture(events: unknown[]): string {
  return events.reduce<string>((latest, raw) => {
    const clock = isRecord(raw) && POLISH_DEPARTURE.test(text(raw.description)) ? rawClock(raw) ?? '' : '';
    return clock > latest ? clock : latest;
  }, '');
}

/** The clock of the partner post abroad that Poland Post's leg relays, as Poczta Polska's adapter picks it. */
function polishPartnerZone(shipment: Record<string, unknown>): string | null {
  const country = recipientCountry(shipment);
  return country && !['PL', 'ES', 'PT'].includes(country) ? countryTimeZone(country) : null;
}

/**
 * 17TRACK's carrier 100222, FedEx International Connect, shows FIC's own scans at its British hubs
 * and, from "RECEIVED BY PARTNER CARRIER" on, the scans of the carrier that delivers in the
 * recipient's country, without a place and on that carrier's clock. 17TRACK labels them all with
 * London's offset: a Dutch post's scans came on the post's summer time under London's, an hour after
 * the post's own times. A row from the handover on that is not placed in Britain is read in the
 * recipient country's zone where 17TRACK names a country on one clock, and otherwise keeps
 * 17TRACK's reading.
 */
const FIC = 100222;
const FIC_HANDOVER = /^received by partner carrier$/i;

/** The wall clock of the first handover to the partner carrier on FIC's leg, or '' without one. */
function ficHandover(events: unknown[]): string {
  return events.reduce<string>((first, raw) => {
    const clock = isRecord(raw) && FIC_HANDOVER.test(text(raw.description).trim()) ? rawClock(raw) ?? '' : '';
    return clock && (!first || clock < first) ? clock : first;
  }, '');
}

/** A zone the adapter reads a row's wall clock on, and how it was chosen (`time_zone_basis`). */
interface Placed { zone: string; basis: ZoneBasis }

/** 17TRACK's carrier 14061, NZ Post. */
const NZ_POST = 14061;
const NZ_DEPARTURE = /^international departure\b/i;
const NZ_AIRLINE = /^in transit with airline\b/i;

/** The country a scan's location names, if any. */
function locationCountry(location: unknown): string | null {
  return typeof location === 'string' && location.trim() ? trackingPlace(location).country : null;
}

/**
 * NZ Post's leg shows NZ Post's wall clocks, and 17TRACK labels them with New
 * Zealand's offset on the day it looks: in October it put +13:00 on August
 * scans, when New Zealand kept +12:00, so an Auckland departure at 13:55 came
 * an hour early (checked 2026-10-10). They are read on Auckland's clock at
 * their own date. On an item NZ Post sends abroad (an S10 number ending NZ), a
 * scan after the international departure, but an airline's, shows the clock
 * where it happened: a Guangzhou customs scan at 12:47 local, which UPU dates
 * the same. Such a scan is read in a borrowed country's zone, as a guess: the
 * country its own location names, else that of the nearest earlier scan after
 * the departure that names one (an airline's included), else the nearest
 * later one's, else `destination`. The guess can be a transit hub's country;
 * Hong Kong, Singapore and China all keep +08:00. A country on several clocks
 * lends none, and the scan stays a wall time. With no country named at all,
 * NZ Post's Auckland reading stays, the last guess: hours off, but the scan
 * keeps its place, and a delivery its instant.
 * Returns the zone and how it was chosen, or null for a wall time, of each scan placed abroad, by its index in the leg.
 */
function nzPostAbroad(events: unknown[], number: string, destination: string | null): Map<number, Placed | null> {
  const abroad = new Map<number, Placed | null>();
  if (!/^[A-Z]{2}\d{9}NZ$/.test(number)) return abroad;
  const scans = events.map((raw, index) => isRecord(raw) ? { index, raw, wall: facilityWall(raw) } : null)
    .filter((scan) => scan !== null);
  const departure = scans.filter(({ raw, wall }) => wall && NZ_DEPARTURE.test(text(raw.description)))
    .map(({ wall }) => wall!).sort()[0];
  if (!departure) return abroad;
  // A scan whose location names New Zealand is back home, on Auckland's clock.
  const after = scans.map(({ index, raw, wall }) => ({ index, wall, airline: NZ_AIRLINE.test(text(raw.description)),
    country: locationCountry(raw.location) }))
    .filter((scan): scan is typeof scan & { wall: string } => scan.wall !== null && scan.wall > departure && scan.country !== 'NZ')
    .sort((a, b) => a.wall < b.wall ? -1 : a.wall > b.wall ? 1 : 0);
  after.forEach((scan, position) => {
    if (scan.airline) return;
    const borrowed = after.slice(0, position).reverse().find((other) => other.country)?.country
      ?? after.slice(position + 1).find((other) => other.country)?.country;
    const country = scan.country ?? borrowed ?? destination;
    const zone = country ? countryTimeZone(country) : null;
    if (country) abroad.set(scan.index, zone ? { zone, basis: scan.country ? 'place' : borrowed ? 'neighbour' : 'destination' } : null);
  });
  return abroad;
}

/**
 * The country an NZ Post item is bound for, when the reply names one: the
 * recipient's country (only that field of the address is read), else the
 * country of the one other post whose leg the reply carries, such as China
 * Post's CN.
 */
function nzPostDestination(shipment: Record<string, unknown>, providers: unknown[]): string | null {
  const recipient = recipientCountry(shipment);
  if (recipient && recipient !== 'NZ') return recipient;
  const others = new Set(providers.map((leg) => isRecord(leg) && isRecord(leg.provider) && leg.provider.key !== NZ_POST
    ? leg.provider.country : null).filter((country): country is string =>
    typeof country === 'string' && /^[A-Z]{2}$/.test(country) && country !== 'NZ'));
  return others.size === 1 ? [...others][0]! : null;
}

/** 17TRACK's carrier 3011, China Post. */
const CHINA_POST = 3011;
/** China Post's leg and those of forwarders that relay its labels: JHGJ (九好国际, 192049 in 17TRACK's carrier list) and Xuchuan's XC (191903). */
const CHINA_POST_LABELS: ReadonlySet<unknown> = new Set([CHINA_POST, 192049, 191903]);
/** Legs whose English wording ends with the place in brackets: Pengyou (捧友, 191878 in 17TRACK's carrier list). */
const BRACKETED_PLACES: ReadonlySet<unknown> = new Set([191878]);
/** 17TRACK's carrier 190157, YTO Express, whose scans it relays in the website's expanded wording. */
const YTO = 190157;
/** Legs whose Chinese sentence names the site it was written at, as their own trackers read it: JD Logistics (191121) and YTO. */
const SENTENCE_SITES: ReadonlyMap<unknown, (sentence: string) => string | undefined> = new Map([[191121, jdDomesticSite], [YTO, ytoDescribedPlace]]);
/** 17TRACK's carrier 100167, XDP, whose scans it writes as their type and description: "CREATE, --". */
const XDP = 100167;
const XDP_SCAN = /^[A-Z][A-Z0-9 /&-]{0,39}, (.+)$/;

/**
 * An XDP scan as other providers give it, so two copies of a scan meet: its description, or
 * its type where XDP writes "--" for none.
 */
function xdpRelayedWording(description: string): string {
  const scan = XDP_SCAN.exec(description.trim());
  if (!scan) return description;
  return scan[1]!.trim() === '--' ? description.trim().slice(0, -scan[1]!.length - 2) : scan[1]!.trim();
}
/** 17TRACK's carrier 192084, Quick Fort. */
const QUICK_FORT = 192084;
/**
 * A Quick Fort row as Quick Fort's own result gives it (`quickFortRow`): 17TRACK copies the
 * tracker's sentence whole, with the place written in it and a delivery's recipient street.
 */
function quickFortRelayed(raw: JsonObject): JsonObject {
  const row = quickFortRow(text(raw.description));
  return { ...raw, description: row.description, ...(row.location && !text(raw.location) ? { location: row.location } : {}) };
}
/** 17TRACK's carrier 100273, Chronopost. */
const CHRONOPOST = 100273;
/** A Chronopost scan as Chronopost's own result gives it, its label at its office (`chronopostOfficeLabel`). */
function chronopostRelayed(raw: JsonObject): JsonObject {
  const read = chronopostOfficeLabel(text(raw.location), text(raw.description));
  return read ? { ...raw, ...read } : raw;
}
/** China Post's mirror of the origin post's outward exchange office: "arrived at" or "left the exchange office abroad". */
const ORIGIN_EXCHANGE = /^(?:到达|离开)境外出口互换局/;

/**
 * China Post's leg mirrors the origin post's outward exchange scans on that
 * post's wall clock (foreign posts scan on their own local time, see
 * [China Post](../../carriers/china-post/README.md)), and 17TRACK labels them
 * with China's +08:00: an NZ Post arrival at 06:09 Auckland time showed four
 * hours late (checked 2026-10-10). On an S10 number from a country on one
 * clock, or from New Zealand, whose exchange scans NZ Post dates on Auckland's
 * clock, they are read on that clock; elsewhere 17TRACK's reading stays.
 */
function originZone(number: string): string | null {
  const origin = isValidS10TrackingNumber(number) ? number.slice(-2) : null;
  return origin === 'NZ' ? 'Pacific/Auckland' : origin && origin !== 'CN' ? countryTimeZone(origin) : null;
}

/** 17TRACK's carrier 10021, Japan Post. */
const JAPAN_POST = 10021;
/**
 * The clock of a Japan Post row 17TRACK places by an office abroad alone, without the country Japan Post's portal
 * gives beside it: Hong Kong's air mail centre, the destination post's, came an hour early under Japan's +09:00. Its
 * town's clock, or its country's where that keeps one, or null for its wall clock alone; undefined for an office in
 * Japan or one the gazetteer does not place.
 */
function japanPostOfficeAbroadZone(location: string): string | null | undefined {
  const office = location.trim() ? locatePlace(location, { countries: ['JP'] }) : null;
  if (!office || office.country === 'JP') return undefined;
  return office.precision === 'city' ? placeTimeZone(office) : countryTimeZone(office.country);
}

/** The origin post's scans Japan Post relays on an item from abroad: its acceptance, export customs and outward exchange office. */
const OUTWARD_SCAN = /^(?:Posting\/Collection|(?:Arrival at|Dispatch from) outward office of exchange|Item (?:presented to|returned from) export Customs)$/;

/**
 * Japan Post's leg relays the origin post's scans on that post's wall clock, as Japan Post's
 * tracker shows them (see [Japan Post](../../carriers/japan-post/README.md)), and 17TRACK
 * labels them with Japan's +09:00: China Post's posting at 16:28 Beijing time showed at
 * 16:28 +09:00, an hour before China Post's own leg puts it. On an S10 number from abroad,
 * from a country on one clock, such a post's copies are read on that clock; elsewhere
 * 17TRACK's reading stays. `home` is the relaying post's country.
 */
function relayedOriginZone(number: string, relay: OriginRelay): string | null {
  const origin = isValidS10TrackingNumber(number) ? number.slice(-2) : null;
  return !origin ? null : origin !== relay.home ? countryTimeZone(origin) : relay.homeZone ?? null;
}

/**
 * A destination post's leg that relays the origin post's scans: its country, the wording that marks them, whether its
 * rows placed in the origin country are them too, and the clock of its own such scans on an item it sends.
 */
interface OriginRelay { home: string; outward?: RegExp; placed?: true; homeZone?: string; inward?: RegExp }

/**
 * Destination posts' legs that relay the origin post's scans on an item from abroad at that post's
 * wall clock under their own country's offset, keyed by 17TRACK's carrier: Japan Post's (10021),
 * ePOST, Korea Post's (11051), Pakistan Post's (16011), Saudi Post's (19071), Norway Post's
 * (14081), Correo Argentino's (1121) and Hongkong Post's (8011). Hongkong Post's copies of Japan Post's
 * scans, placed "JAPAN", kept Tokyo's digits under +08:00, an hour after Japan Post's own rows. The
 * other five repeated China Post's own Beijing digits: Korea Post's arrival at
 * Guangzhou's outward office of exchange showed at 22:46 +09:00 as China Post presented the item to
 * export customs there at 22:46 +08:00, Pakistan Post's and Saudi Post's copies of China Post's
 * export customs scans kept their minute under +05:00 and +03:00, and Norway Post's collection,
 * export terminal and export clearance kept the minutes of China Post's receipt, presentation to
 * export customs and export customs release under +01:00, and Correo Argentino's receipt, arrival at
 * the office of exchange and customs hold kept those of China Post's receipt, presentation to export
 * customs and hold under +00:00. Their copies are worded as the origin's, or placed in the origin
 * country, a name both countries share counting as the post's own; Correo Argentino marks the
 * origin's leg "(Otb)" and its data "(EDI-received)". On an item Argentina sends, those marked rows are
 * Correo Argentino's own scans, at its offices' wall clocks under +00:00 and placed in the destination
 * country: UPU's record of the item gives the same digits at Argentine offices. They are read on
 * Argentina's clock, as the UPU adapter reads them. The rows it marks "(Inb)" on such an item are its copies of the
 * destination post's scans, at that post's wall clocks under the same +00:00: Australia Post's delivery office
 * showed one hours after the lookup that found it. They are read on the clock of the country they are placed in,
 * or the recipient's, and keep their wall clock alone in a country of several. On an item from abroad, the rows it marks
 * "(Inb)" are its own scans, which are on UTC as labeled, as its adapter reads them (`argentinaInwardZone`).
 */
const ORIGIN_RELAYS = new Map<unknown, OriginRelay>([
  [JAPAN_POST, { home: 'JP', outward: OUTWARD_SCAN }],
  [11051, { home: 'KR', outward: /^(?:Posting\/Collection\b|(?:Arrival at|Dispatch from) outward office of exchange$|Item (?:presented to|returned from) export Customs$)/, placed: true }],
  [16011, { home: 'PK', outward: / in origin country$/, placed: true }],
  [19071, { home: 'SA', placed: true }],
  [14081, { home: 'NO', outward: /^The (?:parcel has been collected and is in transit|shipment has arrived at the export terminal|consignment is going through export customs clearance|shipment has cleared export customs|shipment has been sent from origin country)\.?$/ }],
  [1121, { home: 'AR', outward: /\((?:Otb|EDI-received)\)$/i, homeZone: 'America/Argentina/Buenos_Aires', inward: /\(Inb\)$/i }],
  [8011, { home: 'HK', placed: true }],
]);

/** Whether a row of a relaying post's leg is the origin post's scan, as its wording or place shows. */
function originRelayed(relay: OriginRelay, origin: string, raw: Record<string, unknown>): boolean {
  if (relay.outward?.test(text(raw.description).trim())) return true;
  return relay.placed === true && locatePlace(text(raw.location), { countries: [relay.home] })?.country === origin;
}

/**
 * An India Post take-off, landing or bag unloading, which India Post dates with an airport's
 * wall clock labelled UTC, and 17TRACK takes the label at its word: it showed
 * a Mumbai take-off 5.5 hours late and one from Frankfurt 2 hours late
 * (checked 2026-10-08), and an unloading at Paris an hour late. India Post's own adapter places
 * them in the airport's zone, a landing's and an unloading's by the flight route 17TRACK leaves
 * out; 17TRACK's row says nothing reliable about when they came.
 */
const TAKE_OFF = /^(?:aircraft departure|uplift)$/i;
const AIRPORT_CLOCK = /^(?:aircraft departure|uplift|aircraft arrival in transit country|bag unloaded at destination airport)$/i;
function misdatedAirportRow(carrierName: unknown, raw: Record<string, unknown>): boolean {
  return typeof carrierName === 'string' && carrierIdFromName(carrierName) === 'india-post' && AIRPORT_CLOCK.test(text(raw.description).trim());
}

/**
 * India Post's rows from the destination's post, which India Post relays with that office's wall
 * clock labelled as India's, and 17TRACK keeps the label: Sydney's office of exchange receiving an
 * item at 14:04 local came under +05:30, five and a half hours after India Post's own row and
 * Australia Post's scan of the same hand-over put it, and the delivery office's arrival and delivery
 * that follow it, which carry no mark, came as late. As India Post's own adapter reads them, they run
 * from the first row marked "(Inb)" to an outbound mark ("(Otb)") after it, take-offs aside, and take
 * the recipient country's clock when it keeps one, else stay wall times for their place to date.
 * Returns that zone, or null, by the row's index in the leg.
 */
const INBOUND_MARK = /\(Inb\)/i;
const OUTBOUND_MARK = /\(Otb\)/i;
function indiaPostInbound(events: unknown[], destination: string | null): Map<number, Placed | null> {
  const zone = countryTimeZone(destination);
  const placed: Placed | null = zone ? { zone, basis: 'destination' } : null;
  const rows = events.map((raw) => (isRecord(raw) ? { wording: text(raw.description), wall: facilityWall(raw) } : { wording: '', wall: null }));
  const walls = (mark: RegExp, after = '') => rows.flatMap(({ wording, wall }) => (wall && wall > after && mark.test(wording) ? [wall] : [])).sort();
  const entered = walls(INBOUND_MARK)[0];
  if (!entered) return new Map();
  const wayBack = walls(OUTBOUND_MARK, entered)[0];
  return new Map(rows.flatMap(({ wording, wall }, index) => (wall && wall >= entered && (!wayBack || wall < wayBack) && !TAKE_OFF.test(wording)
    ? [[index, placed] as const] : [])));
}

/**
 * 17TRACK's carrier 101032, DPD China, shows DPD China's wall clocks (`time_raw` has no zone), each the
 * scanning facility's, and labels them all with China's offset: a delivery in Spain came seven hours
 * before DPD China's own row of it, an out-for-delivery round at one in the morning. Its rows are dated
 * by their place as DPD China's adapter dates its own scans (carriers/dpd-cn, `legClocks`): China's towns
 * on Shanghai's clock and a destination country on its own.
 */
const DPD_CHINA = 101032;

/**
 * 17TRACK's carrier 11011, Kaz Post, shows Kazpost's wall clocks and labels them with +06:00, the offset Almaty
 * kept until Kazakhstan moved to +05:00 in March 2024: an import customs release came an hour before Kazpost's own
 * row of it, at the same digits. Its rows are dated as Kazpost's adapter dates its own scans (`legClocks`).
 */
const KAZPOST = 11011;

/**
 * A leg's rows dated as `carrier`'s adapter's answer is, by `dateLocalClocks` from their wall clocks, words and places.
 * Returns the zone each takes, or null for a wall time, by the row's index in the leg.
 */
function legClocks(carrier: string, events: unknown[], destination: string | null, readAt: number): Map<number, Placed | null> {
  const rows = events.map((raw) => (isRecord(raw) ? { wall: facilityWall(raw), wording: text(raw.description), location: text(raw.location).trim() } : null));
  const indexes = rows.flatMap((row, index) => (row?.wall ? [index] : []));
  const dated = dateLocalClocks(carrier, { ...(destination ? { destination_country: destination } : {}),
    events: indexes.map((index): CarrierEvent => {
      const { wall, wording, location } = rows[index]!;
      return { local_time: wall!, description: wording, ...(location ? { location } : {}) };
    }) }, readAt).events ?? [];
  return new Map(indexes.map((index, at) => {
    const scan = dated[at];
    return [index, scan?.time && scan.time_zone && scan.time_zone_basis ? { zone: scan.time_zone, basis: scan.time_zone_basis as ZoneBasis } : null] as const;
  }));
}

/**
 * Suhu's rows without a place, on the clock Suhu's own answer is dated on (`legClocks`): from the flight's landing on,
 * the destination's. 17TRACK's +08:00 had Poste Italiane's first scan seven hours early. Rows that stay on Beijing's
 * clock keep 17TRACK's reading.
 */
function suhuClocks(events: unknown[], destination: string | null, readAt: number): Map<number, Placed | null> {
  return new Map([...legClocks('suhu', events, destination, readAt)].filter(([index, placed]) => {
    const raw = events[index];
    return placed !== null && placed.zone !== SUHU_HOME_ZONE && isRecord(raw) && !text(raw.location).trim();
  }));
}

/**
 * 17TRACK's carrier 190164, 17FEIA, shows 17FEIA's wall clocks under the line's `timeZone` label, which it marks
 * the carrier's own: China's +08:00 on the truck's arrivals in Kazakhstan, Russia and Belarus, which 17FEIA's
 * adapter reads on those countries' clocks, three to five hours later. The label is no offset of the scan, as
 * 17FEIA's adapter reads it (carriers/17feia/parser.ts). Its rows are dated as that adapter's answer is: on the
 * zone their words or place give (`seventeenFeiaCopyZone`), the others on their neighbours' clocks by
 * `dateLocalClocks`. Returns that zone, or null for a wall time, by the row's index in the leg.
 */
const SEVENTEEN_FEIA = 190164;
function seventeenFeiaClocks(events: unknown[], destination: string | null, readAt: number): Map<number, Placed | null> {
  const rows = events.map((raw) => {
    if (!isRecord(raw)) return null;
    const wall = rawClock(raw), wording = text(raw.description), location = text(raw.location).trim();
    const zone = wall ? seventeenFeiaCopyZone(wording, location) : null;
    const placed = zone ? firstOccurrence(DateTime.fromISO(wall!, { zone })) : null;
    // The warehouse's steps are on the line's own clock; the truck's arrivals and a relayed scan on their place's.
    const own = zone && placed?.isValid ? { zone, basis: (zone === SEVENTEENFEIA_HOME_ZONE && !/\([A-Z]{2}\)$/.test(location) ? 'carrier' : 'place') as ZoneBasis } : null;
    return { wall, wording, location, own, time: own ? placed!.toISO() ?? undefined : undefined };
  });
  const indexes = rows.flatMap((row, index) => (row?.wall ? [index] : []));
  // A row placed by its words lends its zone to the rows around it, as the adapter's place does.
  const dated = dateLocalClocks('17feia', { ...(destination ? { destination_country: destination } : {}),
    events: indexes.map((index): CarrierEvent => {
      const { wall, wording, location, own, time } = rows[index]!;
      return { local_time: wall!, description: wording, ...(location ? { location } : {}),
        ...(own && time ? { time, time_zone: own.zone, time_zone_basis: 'place' } : {}) };
    }) }, readAt).events ?? [];
  return new Map(indexes.map((index, at) => {
    const own = rows[index]!.own;
    const scan = dated[at];
    return [index, own ?? (scan?.time && scan.time_zone && scan.time_zone_basis
      ? { zone: scan.time_zone, basis: scan.time_zone_basis as ZoneBasis } : null)] as const;
  }));
}

/** The day an estimate's bound names, as written: 17TRACK can put its own offset on a carrier's clock. */
const ESTIMATE_DAY = /^(\d{4}-\d{2}-\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?$/;

function estimateDay(value: unknown): string | null {
  const day = typeof value === 'string' ? ESTIMATE_DAY.exec(value.trim())?.[1] : undefined;
  return day && DateTime.fromISO(day).isValid ? day : null;
}

/** A scan of the arrival in the country the parcel goes to, as forwarders word it, "Arrived at regional destination facility" among them. */
const ARRIVED_THERE = /\barriv(?:e|ed|ing) (?:in|at) (?:the )?(?:destination country|designated destination|regional destination facility)\b/i;
// The arrival at its airport tells it in the United States alone: a flight to the Netherlands can carry parcels for all of Europe.
const ARRIVED_AT_AIRPORT = /\barriv(?:e|ed) at (?:the )?destination international airport\b/i;

// Countries a line's parcels reach by road from its hub in another of them.
const EUROPE: ReadonlySet<string> = new Set(['AT', 'BE', 'BG', 'CH', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GB', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU',
  'LV', 'NL', 'NO', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK']);

/**
 * The country a forwarder's arrival scans place the destination in ("Arrive in the destination country", NL), where they
 * agree. Of scans newest first: a line writes it at its European hub too, and a later scan in another country there says so.
 */
function arrivedIn(events: readonly CarrierEvent[]): string | null {
  const arrived = ({ description, location }: CarrierEvent) => /^[A-Z]{2}$/.test(location ?? '')
    && (ARRIVED_THERE.test(description ?? '') || (location === 'US' && ARRIVED_AT_AIRPORT.test(description ?? '')));
  const countries = new Set(events.filter(arrived).map(({ location }) => location!));
  const [country] = countries;
  if (!country || countries.size > 1) return null;
  const later = events.slice(0, events.map(arrived).lastIndexOf(true)).map(({ location }) => /(?:^|, ?)([A-Z]{2})$/.exec(location ?? '')?.[1] ?? '');
  return EUROPE.has(country) && later.some((there) => there !== country && EUROPE.has(there)) ? null : country;
}

/** Where the parcel goes, its weight and its service, where the carrier's page gave them to 17TRACK. */
function parcelFacts(shipment: Record<string, unknown>, events: readonly CarrierEvent[] = []): Pick<CarrierResult, 'destination_country' | 'weight_kg' | 'service_name'> {
  const misc: Record<string, unknown> = isRecord(shipment.misc_info) ? shipment.misc_info : {};
  const country = recipientCountry(shipment) ?? arrivedIn(events);
  const kilograms = Number(text(misc.weight_kg));
  const service = text(misc.service_type).replace(/\s+/g, ' ').trim();
  return { ...(country ? { destination_country: country } : {}), ...(kilograms > 0 && kilograms < 100_000 ? { weight_kg: kilograms } : {}),
    ...(/\p{L}/u.test(service) && service.length <= 80 ? { service_name: service } : {}) };
}

/**
 * The carrier's delivery estimate 17TRACK relays, `time_metrics.estimated_delivery_date`
 * with source `Official`, as days: one, or a range from `from` to `to`. 17TRACK's own
 * forecast (source `17TRACK`) and an estimate on a delivered or returned parcel are left out.
 */
function carrierEstimate(shipment: Record<string, unknown>, stage: string | undefined): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const metrics: Record<string, unknown> = isRecord(shipment.time_metrics) ? shipment.time_metrics : {};
  const estimate: Record<string, unknown> = isRecord(metrics.estimated_delivery_date) ? metrics.estimated_delivery_date : {};
  if (typeof estimate.source !== 'string' || estimate.source.trim().toLowerCase() !== 'official'
    || stage === 'delivered' || stage === 'returned') return {};
  const to = estimateDay(estimate.to);
  const from = estimateDay(estimate.from);
  if (!to || (from && from > to)) return {};
  return from && from < to ? { expected_delivery: to, expected_delivery_from: from } : { expected_delivery: to };
}

/** A field 17TRACK's form will not submit empty: its pattern, if any, rejects an empty value. */
function requiresValue(pattern: unknown): boolean {
  if (typeof pattern !== 'string') return true;
  try { return !new RegExp(pattern).test(''); } catch { return true; }
}

/**
 * The fields 17TRACK lists for the carrier it picked are that carrier's form,
 * not a diagnosis: for PostNL it asks for a destination country, which its
 * pattern requires, beside an optional postcode (checked 2026-10-10). Only a
 * postcode the form requires, and the only field it requires, is a prompt.
 * An optional one is no prompt: on the benchmark's four (DPD France, GEODIS,
 * The Courier Guy under GLS), no source had the parcel, and 17TRACK returns
 * those carriers' history without a postcode when it has it.
 */
function requestsPostcode(shipment: Record<string, unknown>): boolean {
  return takesPostcode(shipment) && formFields(shipment).some(field => field.postcode && requiresValue(field.pattern));
}

/** Whether a postcode alone completes the form: it has a field for one, and requires no other. */
function takesPostcode(shipment: Record<string, unknown>): boolean {
  const fields = formFields(shipment);
  return fields.some(field => field.postcode) && !fields.some(field => !field.postcode && requiresValue(field.pattern));
}

function formFields(shipment: Record<string, unknown>): { postcode: boolean, pattern: unknown }[] {
  return Array.isArray(shipment.params_v2)
    ? shipment.params_v2.filter(isRecord).map(p => ({ postcode: p.key === 'postal_code', pattern: p.regex }))
    : [shipment.param, ...Array.isArray(shipment.params) ? shipment.params as unknown[] : []].filter(isRecord)
      .map(p => ({ postcode: p.type === 'PostalCode', pattern: p.format }));
}

/**
 * Whether the form 17TRACK lists for the matching shipment can be submitted with
 * a postcode. It can't without a field for one, as when 17TRACK detects no
 * carrier for the number, nor when it also requires another field, as PostNL's
 * does the destination country.
 */
function offersPostcode(payload: unknown, number: string): boolean {
  if (!isRecord(payload) || !Array.isArray(payload.shipments)) return false;
  const matches = payload.shipments.filter((s) => isRecord(s) && s.number === number);
  return matches.length === 1 && isRecord(matches[0]) && takesPostcode(matches[0]);
}

/**
 * The last mile's carrier and number 17TRACK lists for the parcel (`misc_info.local_number`),
 * as Poste Italiane's 5P code for a line Huaya Express hands to it. The carrier is the one
 * 17TRACK names (`local_key`, `local_provider`) when its own rule claims the number. The site's
 * reply can name none: the number then names the one carrier whose high-confidence rule alone
 * claims it, unless the recipient's country 17TRACK states is not among that carrier's. The number
 * asked, or one no carrier claims so, names none.
 */
function localPartner(shipment: Record<string, unknown>, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const misc = isRecord(shipment.misc_info) ? shipment.misc_info : null;
  if (!misc || typeof misc.local_number !== 'string') return {};
  const id = misc.local_number.toUpperCase().replace(/[\s.-]/g, '');
  if (id === number || !/^[A-Z0-9]{4,40}$/.test(id)) return {};
  const detected = detectCarrierMatch(id);
  const provider = isRecord(misc.local_provider) ? misc.local_provider : null;
  const name = typeof misc.local_provider === 'string' ? text(misc.local_provider) : typeof provider?.name === 'string' ? text(provider.name) : '';
  const key = misc.local_key || provider?.key;
  if (name || key) {
    const carrier = seventeenTrackKeyCarrier(key) ?? (name ? carrierIdFromName(name) ?? brandCarrierForNumber(name, id) : undefined);
    return carrier && (detected.candidates as readonly string[]).includes(carrier) ? { delivery_carrier: carrier, delivery_tracking_number: id } : {};
  }
  if (detected.confidence !== 'high' || detected.candidates.length !== 1) return {};
  const country = recipientCountry(shipment);
  const countries = carrierDefinition(detected.carrier).countries;
  return country && countries && !countries.includes(country) ? {} : { delivery_carrier: detected.carrier, delivery_tracking_number: id };
}

/**
 * 17TRACK's carrier 100624, Goodluck Courier Service in India, relays a tracker that answers numbers Goodluck never issued
 * with other customers' consignments: one trail then books and delivers a parcel in town after town. Goodluck's own numbers
 * are runs of eight or nine digits, and one consignment is delivered once.
 */
const GOODLUCK_COURIER = 100624;
function othersConsignments(provider: unknown, number: string): boolean {
  if (!isRecord(provider) || !isRecord(provider.provider) || provider.provider.key !== GOODLUCK_COURIER || !Array.isArray(provider.events)) return false;
  return !/^\d{8,9}$/.test(number)
    || provider.events.filter((raw: unknown) => isRecord(raw) && /^delivered$/i.test(text(raw.description).trim())).length > 1;
}

export function parse17TrackResponse(payload: unknown, trackingNumber: string, postcode: string | null = null): CarrierResult {
  const number = numberOf(trackingNumber);
  if (!isRecord(payload) || !isRecord(payload.meta) || !Number.isInteger(payload.meta.code)) {
    throw new SchemaError(SOURCE, '17TRACK lookup unavailable');
  }
  if (payload.meta.code !== 200) {
    const code = Number(payload.meta.code);
    // Keep the provider's short reason (e.g. for the intermittent code 400) visible in Sentry.
    const message = typeof payload.meta.message === 'string' ? text(payload.meta.message).slice(0, 120) : undefined;
    throw lookupError(code, message);
  }
  if (!Array.isArray(payload.shipments)) throw new SchemaError(SOURCE, '17TRACK lookup unavailable');
  const matches = payload.shipments.filter((s) => isRecord(s) && s.number === number);
  if (matches.length === 1 && isRecord(matches[0]) && Number.isInteger(matches[0].code) && matches[0].code !== 200) {
    // A shipment-level code is the lookup's own progress, never a verification wall.
    const code = Number(matches[0].code);
    // Observed repeatedly for valid references whose other providers have history.
    // Scope this to the matching shipment; envelope errors and unknown shapes remain failures.
    if (code === 400 && matches[0].shipment === null) {
      if (!postcode && requestsPostcode(matches[0])) throw new InputRequiredError(SOURCE, 'postcode');
      throw new SeventeenTrackNoHistoryError();
    }
    if (code === 402) throw new SeventeenTrackQuotaError();
    if (code === 403) throw new SeventeenTrackRefusedCarrierError();
    throw new SeventeenTrackLookupError(code === 100 ? 'lookup_pending' : 'lookup_unavailable', code);
  }
  if (matches.length !== 1 || !isRecord(matches[0]) || matches[0].code !== 200 || !isRecord(matches[0].shipment)) {
    throw new SchemaError(SOURCE, '17TRACK has no matching shipment history');
  }
  const shipment = matches[0].shipment;
  const tracking = shipment.tracking;
  if (!isRecord(tracking) || !Array.isArray(tracking.providers) || tracking.providers.length > MAX_PROVIDERS) {
    throw new SchemaError(SOURCE, '17TRACK returned invalid providers');
  }
  const providers = tracking.providers.filter((provider: unknown) => !othersConsignments(provider, number));
  if (providers.length === 0 && tracking.providers.length > 0) throw new SeventeenTrackNoHistoryError();
  const events: CarrierEvent[] = [];
  let count = 0;
  let undated = 0;
  const latest = new LatestScan(SOURCE);
  const now = DateTime.now();
  for (const provider of providers) {
    if (!isRecord(provider) || !Array.isArray(provider.events)) throw new SchemaError(SOURCE, '17TRACK returned invalid provider history');
    const reported = isRecord(provider.provider) ? provider.provider : {};
    const name = universalCarrierHints([seventeenTrackLegName(reported)]).reported_carriers[0];
    const operator = { ...(name ? { reporting_carrier: name } : {}),
      ...(typeof reported.key === 'number' && Number.isSafeInteger(reported.key) ? { reporting_carrier_key: reported.key } : {}) };
    const utc = relaysUtcClock(reported.key);
    const nz = reported.key === NZ_POST;
    const india = typeof name === 'string' && carrierIdFromName(name) === 'india-post';
    const abroad = provider.events.length > MAX_EVENTS ? new Map<number, Placed | null>()
      : nz ? nzPostAbroad(provider.events, number, nzPostDestination(shipment, providers))
        : india ? indiaPostInbound(provider.events, recipientCountry(shipment))
          : reported.key === DPD_CHINA ? legClocks('dpd-cn', provider.events, recipientCountry(shipment), now.toMillis())
            : reported.key === KAZPOST ? legClocks('kazpost', provider.events, recipientCountry(shipment), now.toMillis())
            : reported.key === SUHU ? suhuClocks(provider.events, recipientCountry(shipment), now.toMillis())
              : reported.key === SEVENTEEN_FEIA ? seventeenFeiaClocks(provider.events, recipientCountry(shipment), now.toMillis()) : new Map<number, Placed | null>();
    const relay = ORIGIN_RELAYS.get(reported.key);
    // On an item Korea sends, Korea Post's rows after the item leaves Korea, which are the destination post's.
    const koreaAbroad = reported.key === KOREA_POST && isValidS10TrackingNumber(number) && number.endsWith('KR') && provider.events.length <= MAX_EVENTS
      ? koreanLeg(provider.events.map((raw: unknown) => (isRecord(raw) ? text(raw.description) : '')), number).map((korean) => !korean) : [];
    const koreaBound = koreaAbroad.length ? recipientCountry(shipment) : null;
    const origin = reported.key === CHINA_POST ? originZone(number) : relay ? relayedOriginZone(number, relay) : null;
    // China Post's copies of the destination post's own scans keep that post's wall clock, as China Post's adapter
    // reads them, and 17TRACK labels them with China's offset: Correos's arrival at its exchange office at 09:25
    // Madrid time showed in China Post's leg at 09:25 +08:00, seven hours before Correos's own row of it.
    // Its copies of Russian Post's scans name no office: they take the clock most of Russia keeps, Moscow's. Read
    // on China's, a customs scan came five hours early.
    // Bound for another country of several clocks, they keep their wall clock: Correios's hold at customs in Curitiba
    // showed at its Brasília digits under +08:00, eleven hours before Correios's own row of it. The US's stay on
    // 17TRACK's reading, as China Post relays USPS's rows on Beijing's clock, and Argentina's are on UTC.
    const chinaPostBound = reported.key === CHINA_POST ? recipientCountry(shipment) : null;
    const inbound = !chinaPostBound ? null : chinaPostBound === 'RU' ? mainZone('RU') : countryTimeZone(chinaPostBound);
    const chinaPostAll = reported.key === CHINA_POST && provider.events.length <= MAX_EVENTS ? provider.events.map((raw: unknown) => (
      isRecord(raw) ? { wording: text(raw.description), wall: wallMillis(raw), place: text(raw.location).trim() } : { wording: '', wall: Number.NaN, place: '' })) : [];
    const chinaPostRows = chinaPostBound && chinaPostBound !== 'US' ? chinaPostAll : [];
    const exportCustoms = chinaPostExportCustomsRows(chinaPostAll);
    const destination = chinaPostDestinationRows(chinaPostRows);
    const landings = chinaPostLandings(chinaPostRows, chinaPostBound);
    const salvador = reported.key === CORREO_EL_SALVADOR;
    const miami = reported.key === SKYPOSTAL && provider.events.length <= MAX_EVENTS ? skypostalSteps(provider.events) : [];
    const sender = salvador && isValidS10TrackingNumber(number) ? countryTimeZone(number.slice(-2)) : null;
    const bound = reported.key === SWISS_POST ? recipientCountry(shipment) : null;
    const laPosteProduct = reported.key === LA_POSTE && isValidS10TrackingNumber(number) ? numberProduct(number) : '';
    const shiprocket = reported.key === SHIPROCKET;
    const hywl = reported.key === HYWL;
    const juxi = reported.key === JUXI_EXPRESS;
    const juxiBound = juxi ? recipientCountry(shipment) : null;
    // The delivering carrier's own feed in Juxi's history, at its instant under 17TRACK's +08:00.
    const juxiFeed = juxi ? juxiExpressFeedRows(provider.events.map((raw: unknown) => (
      isRecord(raw) ? { location: text(raw.location), wording: text(raw.description) } : { location: '', wording: '' }))) : [];
    const huahan = reported.key === HUAHAN;
    const huahanBound = huahan ? recipientCountry(shipment) : null;
    const huahanUsps = huahan && huahanUspsFeed(provider.events.map((raw: unknown) => (isRecord(raw) ? text(raw.description) : '')));
    // The clocks HuaHan's adapter reads the rows after its hand-off on; Landmark Global's relay keeps 17TRACK's reading.
    const huahanRows = huahan ? provider.events.map((raw: unknown) => ({ description: isRecord(raw) ? text(raw.description) : '' })) : [];
    const huahanRelay = huahan && !huahanLandmarkRelay(huahanRows) ? huahanRelayZones(huahanRows, huahanBound) : [];
    const firstLine = reported.key === FIRST_LINE || reported.key === OCK;
    const piggy = reported.key === PIGGY_EXPRESS;
    const cne = reported.key === CNE;
    const jiayouClocks = reported.key === JIAYOU && provider.events.length <= MAX_EVENTS ? jiayouCopyClocks(provider.events.map((raw: unknown) => (
      isRecord(raw) ? { local: rawClock(raw), place: text(raw.location), description: text(raw.description) } : { local: null, place: '', description: '' })), now.toMillis()) : [];
    const suhu = reported.key === SUHU;
    const shouwu = reported.key === SHOUWU;
    const jsRows = reported.key === JS_EXPRESS && provider.events.length <= MAX_EVENTS ? provider.events.map((raw: unknown) => (
      isRecord(raw) ? { local: rawClock(raw) ?? '', status: text(raw.description), address: text(raw.location) } : { local: '', status: '', address: '' })) : [];
    const jsZones = jsExpressRowZones(jsRows);
    const jsContradicted = jsExpressContradictedRows(jsRows);
    const daiPost = reported.key === DAI_POST;
    const quickRabbit = reported.key === QUICK_RABBIT;
    const venipak = reported.key === VENIPAK;
    const dpdGroup = reported.key === DPD_GROUP;
    const usps = reported.key === USPS;
    const uspsBound = usps ? recipientCountry(shipment) : null;
    const uspsWordings = usps ? provider.events.map((raw: unknown) => (isRecord(raw) ? text(raw.description) : '')) : [];
    const brt = reported.key === BRT;
    const fedex = reported.key === FEDEX;
    const chile = reported.key === CORREOS_CHILE;
    const anjunExpress = reported.key === ANJUN_EXPRESS;
    const neighbourExpress = reported.key === NEIGHBOUR_EXPRESS;
    const purolator = reported.key === PUROLATOR;
    const alibabaCom = reported.key === ALIBABA_COM;
    // The newest country abroad the leg's rows name alone: La Poste's offices come without theirs.
    const alibabaBound = !alibabaCom || provider.events.length > MAX_EVENTS ? null : provider.events.map((raw: unknown) => (
      isRecord(raw) ? countryCode(text(raw.location)) : null)).find((country) => country && !ALIBABA_CHINA.has(country)) ?? null;
    const correiosBr = reported.key === CORREIOS_BRAZIL;
    const postnl = POSTNL_KEYS.has(reported.key);
    const postnlDestination = postnl ? postnlDestinationZone(recipientCountry(shipment)) : null;
    const aramex = reported.key === ARAMEX;
    const dhlPaket = reported.key === DHL_PAKET;
    const sdh = reported.key === SDH_EXPRESS;
    const rongding = reported.key === RONGDING;
    const correos = reported.key === CORREOS_SPAIN;
    const mexico = reported.key === MEXICO_POST;
    // An item on its way to Colombia, as Correos de México's adapter tells 4-72's offices by their codes.
    const colombianRoute = mexico && provider.events.some((raw: unknown) => isRecord(raw) && countryCode(text(raw.location)) === 'CO');
    const poland = reported.key === POLAND_POST;
    const departed = poland ? polishDeparture(provider.events) : '';
    const partner = poland ? polishPartnerZone(shipment) : null;
    // The post an item to Poland comes from, whose scans the leg relays until the arrival there.
    const sendingPost = poland ? pocztaPolskaPartnerClock(number, null)?.zone ?? null : null;
    const reachedPoland = sendingPost ? polishArrival(provider.events) : '';
    const handedOver = reported.key === FIC ? ficHandover(provider.events) : '';
    const delivering = handedOver ? countryTimeZone(recipientCountry(shipment)) : null;
    const labelled = labelZone(reported);
    const ctt = reported.key === CTT;
    const countries = ctt ? [recipientCountry(shipment, 'shipper_address'), recipientCountry(shipment)] : [];
    const agencyScans = ctt ? provider.events.flatMap((raw: unknown) => isRecord(raw)
      ? [{ at: wallMillis(raw), zone: agencyZone(text(raw.location), countries) }] : []) : [];
    for (const [index, raw] of provider.events.entries()) {
      if (++count > MAX_EVENTS || !isRecord(raw)) throw new SchemaError(SOURCE, '17TRACK returned invalid events');
      if (undatedScan(raw)) undated++;
      const japanOutward = reported.key === JAPAN_POST && OUTWARD_SCAN.test(text(raw.description).trim());
      // A Japan Post row placed by its country, on that country's clock as Japan Post's adapter reads it, or by its office
      // abroad on that office's, or null for its wall clock alone: the destination post's delivery office showed at its
      // Beijing digits under +09:00.
      const japanZone = reported.key === JAPAN_POST ? japanPostCountryZone(text(raw.location)) : undefined;
      const japanCountry = reported.key === JAPAN_POST && japanZone === undefined ? japanPostOfficeAbroadZone(text(raw.location)) : japanZone;
      const scanPlace = japanOutward ? locatePlace(text(raw.location), { countries: ['JP'] }) : null;
      const exchange = scanPlace || (origin && (relay ? originRelayed(relay, number.slice(-2), raw) : ORIGIN_EXCHANGE.test(text(raw.description).trim())));
      const exchangeZone = !scanPlace ? origin : scanPlace.precision === 'city' ? placeTimeZone(scanPlace) : countryTimeZone(scanPlace.country);
      const arrived = destination.has(index);
      const landed = landings.get(index);
      // China Post's copy of the destination post's row, placed by its office abroad: that town's clock.
      const postOffice = reported.key === CHINA_POST && !arrived ? chinaPostOfficeAbroadZone(text(raw.location)) : undefined;
      // Its copy of the origin post's acceptance of an item from abroad, and of the customs there: that country's clock, or null
      // for its wall clock alone.
      const acceptedIn = reported.key === CHINA_POST ? chinaPostAcceptedAbroad(text(raw.description)) ?? exportCustoms.get(index) : undefined;
      const accepted = acceptedIn && countryTimeZone(acceptedIn);
      // A post's inward scan: on an item it sends, the destination post's that it relays, on that country's clock, or null for its
      // wall clock alone; on an item from abroad, its own, on UTC, or on its country's clock before its adapter reads them so.
      const inward = relay?.inward && isValidS10TrackingNumber(number) && relay.inward.test(text(raw.description).trim()) ? relay : null;
      const inwardCountry = inward ? locationCountry(raw.location) ?? (number.slice(-2) === inward.home ? recipientCountry(shipment) : inward.home) : null;
      const copied = !inward ? undefined : inwardCountry === inward.home && inward.homeZone ? argentinaInwardZone(facilityWall(raw) ?? '') ?? inward.homeZone
        : countryTimeZone(inwardCountry);
      // Korea Post's copy of the destination post's scan: that post's clock, or null for its wall clock alone.
      const korean = koreaAbroad[index] ? koreaPostAbroadZone(text(raw.location), koreaBound) : undefined;
      const own = !salvador ? null : OUTBOUND.test(text(raw.description)) ? sender : 'UTC';
      // The destination post's scan Swiss Post relays, its wall clock under Swiss Post's offset, or Huiyi Logistics' row in China under "+00:00".
      const relayed = bound ? swissPostDestinationZone(text(raw.description), text(raw.location), bound)
        : hywl && hywlInChina(text(raw.location)) ? HYWL_CHINA_ZONE : null;
      // La Poste's copy of a partner post's scan abroad: the office's wall clock, as La Poste labels it for the product.
      const office = laPosteProduct && isRecord(raw.time_raw) && typeof raw.time_raw.timezone === 'string' ? locationCountry(raw.location) : null;
      const posted = office && !LA_POSTE_COUNTRIES.has(office) && typeof raw.time_iso === 'string' && explicitOffsetTime(raw.time_iso)
        ? partnerWall(raw.time_iso, laPosteProduct, false) : null;
      // A USPS facility's clock in its state's zone, where its place names one, on USPS's leg or on Rongding's copy of it.
      // UPS's facility scan of a Ground Saver parcel in USPS's feed is on Eastern time.
      const uspsCountry = usps ? locationCountry(raw.location) : null;
      const uspsPartner = usps ? uspsPartnerZone(number, text(raw.description), uspsWordings) : null;
      const facility = usps && (!uspsCountry || uspsCountry === 'US') ? uspsPartner ?? uspsScanZone(text(raw.location))
        : rongding ? rongdingUspsZone(text(raw.location)) : null;
      // A USPS row on the clock of the town the gazetteer finds, abroad that country's, or its wall clock alone where the country keeps several.
      const located = usps && !facility ? uspsPlaceZone(text(raw.location), uspsBound) : undefined;
      // Correos's copy of the origin post's scan on an item from abroad: that post's zone.
      const sent = correos ? correosOriginZone(number, { wording: text(raw.description) }) : undefined;
      // Correos de México's scan, at the tracker's digits: the clock its adapter reads them on, or null for its wall clock.
      const mexican = mexico ? mexicoPostClock(raw, colombianRoute) : undefined;
      // J&T's scan in Saudi Arabia, which 17TRACK shows at its Beijing digits.
      const saudi = reported.key === J_AND_T_SAUDI ? jAndTSaudiWall(raw) : null;
      // Correios Brazil's copy of the sending post's scan abroad: that country's clock, or null for its wall clock.
      const sending = correiosBr ? correiosAbroadZone(text(raw.location)) : undefined;
      // Alibaba.com Logistics' row placed abroad: that place's clock, or null for its wall clock.
      const alibabaAbroad = alibabaCom ? alibabaAbroadZone(text(raw.location), text(raw.description), alibabaBound) : undefined;
      // PostNL's UTC record, Aramex's row in a country on one clock, or the delivering carrier's row SDH relays at an American town.
      const postnlUtc = postnl && postnlUtcRecord(raw);
      // PostNL's copy of the destination post's scan, on the destination's clock.
      const postnlArrived = postnlDestination && POSTNL_DESTINATION_SCAN.test(text(raw.description).trim()) ? postnlDestination : null;
      const aramexZone = aramex ? countryTimeZone(locationCountry(raw.location)) : null;
      const sdhTown = sdh ? sdhTownZone(text(raw.location)) : null;
      // DHL Paket's row placed abroad under Germany's offset: its country's clock, or null for its wall clock alone.
      const dhlAbroad = dhlPaket ? dhlPaketAbroadZone(raw, now) : undefined;
      // A local carrier's scan abroad that Juxi Express or HuaHan relays: its place's clock, or null for its wall clock alone.
      // A partner's row HuaHan relays without a place on the partner's clock, as HuaHan's adapter reads it: CTT Express's notice.
      const huahanPartner = huahan && !text(raw.location).trim() ? huahanPartnerZone(text(raw.description)) : null;
      // The delivering carrier's row after the hand-off without a place, on the destination's clock where it keeps one.
      const huahanHanded = huahan && !huahanPartner && !text(raw.location).trim() ? huahanRelay[index] ?? null : null;
      const huahanPlace = huahan ? huahanPartner ?? huahanHanded ?? huahanAbroadZone(text(raw.location), huahanBound, text(raw.description)) : undefined;
      // A row its place's clock dates after the read is on Beijing's, as its arrival at the airport is: 17TRACK's reading stays.
      const huahanZone = huahanPlace && !huahanPartner && aheadOf(raw, huahanPlace, now) ? undefined : huahanPlace;
      // USPS's own row in HuaHan's copy of its feed, on Beijing's clock: 17TRACK's +08:00 gives its instant, kept where no zone places it.
      const beijing = huahanUsps && huahanZone !== undefined && huahanUspsRow(text(raw.description));
      const juxiAbroad = juxi ? juxiExpressAbroadZone(text(raw.location), text(raw.description), juxiBound)
        : beijing && huahanZone === null ? undefined : huahanZone;
      // The facility's clock a HuaHan row abroad states in its wording, as USPS's sentences do, or USPS's instant on that facility's clock.
      // So does a row of the delivering carrier's own feed that Juxi relays.
      const stated = huahan && juxiAbroad !== undefined
        ? huahanStatedWall(text(raw.description)) ?? (beijing && juxiAbroad ? zonedWall(raw, juxiAbroad) : null)
        : juxiFeed[index] && juxiAbroad ? zonedWall(raw, juxiAbroad) : null;
      // JS Express's row on the clock its own adapter reads it on, whatever offset it states.
      const jsZone = jsZones[index] ?? null;
      // JiaYou's row on the clock its adapter reads, or null for its wall clock.
      const jiayou = jiayouClocks[index];
      // A FIRST LINE, OCK, CNE, Suhu or Shouwu row at the destination, or any of Piggy Express's, on its facility's wall clock.
      const firstLineAbroad = piggy ? true : cne ? cneAirportAbroad(text(raw.location)) : shouwu ? shouwuCopyAbroad(text(raw.location), text(raw.description))
        : (firstLine || suhu) && text(raw.location).trim() !== '' && !firstLineInChina(text(raw.location))
          && !(reported.key === FIRST_LINE && threePeRemark(text(raw.description), text(raw.location).trim()))
          && !(suhu && SUHU_CHINA.test(text(raw.location).trim()));
      // Poland Post's scan on Warsaw's clock, or a partner's after the departure from Poland on the recipient's.
      const left = poland && departed !== '' && (rawClock(raw) ?? '') > departed;
      const beforePoland = sendingPost && !text(raw.location).trim() && (!reachedPoland || (rawClock(raw) ?? '') < reachedPoland) ? sendingPost : null;
      const polish = !poland ? null : beforePoland ?? (left ? partner : 'Europe/Warsaw');
      // FIC's partner's scan from the handover on, unless placed in Britain, on the recipient's clock.
      const handed = delivering && (rawClock(raw) ?? '') >= handedOver && locationCountry(raw.location) !== 'GB' ? delivering : null;
      // CTT's scan on the clock its place names, or the paired site's clock for a blank-place acceptance.
      const named = ctt ? cttSiteZone(text(raw.location), countries) : null;
      const intake = ctt && !text(raw.location) ? agencyIntake(wallMillis(raw), agencyScans) : null;
      const site = named ?? intake;
      // A facility's clock, CTT's, A1's UTC, NZ Post's, Poland Post's, FIC's partner's, Correos de El Salvador's, Correos de Chile's, Anjun Express's, Neighbour Express's, Purolator's, Shiprocket's, DAI Post's, Quick Rabbit's, Venipak's, Juxi Express's partner's abroad or an origin post's, on which 17TRACK puts one offset for the whole parcel.
      // Correios Brazil's copy of the sending post's scan, which 17TRACK labels with Brasília's offset, and Correos de México's at the tracker's digits.
      // PostNL's UTC records and copies of the destination post's scans, Aramex's rows and the delivering carrier's rows SDH relays,
      // which 17TRACK labels with its carrier's offset,
      // and DHL Paket's rows abroad, under Germany's.
      const read = facility || located !== undefined || juxiAbroad !== undefined || site || relaysFacilityClock(name) || utc || nz || abroad.has(index) || polish || handed || exchange || arrived || landed !== undefined || postOffice !== undefined || accepted !== undefined || own || chile
        || anjunExpress || neighbourExpress || purolator || shiprocket || daiPost || quickRabbit || venipak || dpdGroup || sent !== undefined || sending !== undefined || alibabaAbroad !== undefined || mexican !== undefined
        || copied !== undefined || japanCountry !== undefined || korean !== undefined || postnlUtc || postnlArrived || aramexZone || sdhTown || dhlAbroad !== undefined || jiayou !== undefined;
      // Any other row 17TRACK labelled with its zone's offset on the day it looks, not on the scan's.
      const season = jsZone || relayed || hywl || firstLineAbroad || read || poland || posted || miami[index] ? null : seasonZone(raw, labelled, now);
      const airport = jsZone || relayed || hywl || firstLineAbroad || read || poland || posted || season || miami[index] ? null
        : outOfSeasonZone(raw, reported.key === JS_EXPRESS);
      // A destination post's copy of the origin post's scan keeps that post's digits under whatever offset labels them, its own included.
      const wall = stated ?? posted ?? mexican?.wall ?? saudi ?? (jsZone || miami[index] || airport || relayed || hywl || firstLineAbroad || sending !== undefined || japanCountry !== undefined || dhlAbroad !== undefined || jiayou !== undefined
        || (relay && exchange) || (reported.key === SEVENTEEN_FEIA && abroad.has(index)) ? rawClock(raw)
        : read || season ? facilityWall(raw) : null);
      // A label its mailer wrote on UTC, which the facility's zone dates after the read, as USPS's adapter reads it.
      const scanned = facility && wall ? uspsRowZone(wall, facility, text(raw.description), now.toMillis()) : facility;
      // The zone the wall clock is read on, and how it was chosen.
      const at = (zone: string | null, basis: ZoneBasis): Placed | null => zone ? { zone, basis } : null;
      const chosen = !wall ? null : posted ? at(countryTimeZone(office), 'place') : saudi ? at(RIYADH, 'carrier') : jsZone ? at(jsZone, 'carrier') : miami[index] ? at('America/New_York', 'carrier') : airport ? at(airport, 'place') : season ? at(season, 'carrier') : hywl ? at(relayed, 'place') : firstLineAbroad ? null
        : located !== undefined ? at(located, 'place') : huahanPartner ? at(huahanPartner, 'carrier') : huahanHanded ? at(huahanHanded, 'destination') : juxiAbroad !== undefined ? at(juxiAbroad, juxiAbroad === 'UTC' ? 'carrier' : 'place') : relayed ? at(relayed, 'destination')
        : scanned ? at(scanned, uspsPartner ? 'carrier' : 'place') : site ? at(site, intake ? 'neighbour' : 'place') : own ? at(own, 'place')
        : korean !== undefined ? korean : sent !== undefined ? at(sent, 'place') : copied !== undefined ? at(copied, 'destination') : japanCountry !== undefined ? at(japanCountry, 'place') : mexican ? at(mexican.zone, 'place') : sending !== undefined ? at(sending, 'place') : alibabaAbroad !== undefined ? at(alibabaAbroad, 'place') : abroad.has(index) ? abroad.get(index) ?? null
        : exchange ? at(exchangeZone, 'place') : postOffice !== undefined ? at(postOffice, 'place') : accepted !== undefined ? at(accepted, 'place') : arrived ? (chinaPostBound === 'AR' ? at(argentinaInwardZone(wall), 'carrier') : null) ?? at(inbound, 'destination') : landed ? at(landed, 'destination') : utc || postnlUtc ? at('UTC', 'carrier') : postnlArrived ? at(postnlArrived, 'destination')
        : aramexZone ? at(aramexZone, 'place') : sdhTown ? at(sdhTown, 'place') : dhlAbroad !== undefined ? at(dhlAbroad, 'place') : jiayou !== undefined ? jiayou
        : polish ? at(polish, left && !beforePoland ? 'destination' : 'carrier') : handed ? at(handed, 'destination')
        : nz ? at('Pacific/Auckland', 'carrier') : quickRabbit ? at('Europe/Madrid', 'carrier') : venipak ? at('Europe/Vilnius', 'carrier') : dpdGroup ? dpdGroupClock(raw.location)
        : chile ? at(facilityZone(text(raw.location)), 'place') ?? at('America/Santiago', 'carrier')
        : anjunExpress ? at(anjunExpressZone(text(raw.location)), 'place')
        : neighbourExpress ? at(neighbourExpressZone(text(raw.location)), 'place')
        : purolator ? at(purolatorZone(text(raw.location)), 'place')
        : shiprocket ? at(placedInIndia(text(raw.location)) ? 'Asia/Kolkata' : null, 'place')
        : at(daiPost ? daiPostRelayZone(text(raw.description), text(raw.location)) : facilityZone(text(raw.location)), 'place');
      const zone = chosen?.zone ?? null;
      const placed = wall && zone ? firstOccurrence(DateTime.fromISO(wall, { zone })) : null;
      let parsed: CarrierEvent | null;
      // YTO's wording without its hotline, as YTO's own result has it.
      const scan = reported.key === YTO ? { ...raw, description: ytoRelayedWording(text(raw.description)) }
        : reported.key === XDP ? { ...raw, description: xdpRelayedWording(text(raw.description)) }
          : piggy ? { ...raw, location: piggyPlace(text(raw.location)) }
            : reported.key === CHRONOPOST ? chronopostRelayed(raw) : reported.key === QUICK_FORT ? quickFortRelayed(raw) : raw;
      try { parsed = seventeenTrackEvent(scan, operator, placed?.isValid ? placed.toUTC().toISO() ?? undefined : undefined); }
      catch (cause) { throw new SchemaError(SOURCE, '17TRACK returned an invalid tracking event', { cause }); }
      if (!parsed || jsContradicted[index] || (reported.key === DHL_ECOMMERCE_US && !parsed.location && DHL_ECOMMERCE_EN_ROUTE.test(parsed.description ?? ''))) continue;
      const jiayouStep = jiayou === undefined ? null : jiayouStage(parsed.description ?? '');
      if (jiayouStep?.source === 'carrier_map') Object.assign(parsed, { stage: jiayouStep.stage, stage_source: jiayouStep.source });
      // A notice its map leaves out, such as UniUni's that it expects the parcel, moves nothing, whatever 17TRACK files it under.
      else if (jiayou !== undefined && isJiayouNotice(parsed.description ?? '')) Object.assign(parsed, { stage: 'pending', stage_source: 'none' });
      // China Post words its labels in Chinese only, on its own leg and on a forwarder's that relays them: they
      // show in English where it is known, staged as the Chinese was, with the place left to the location, or
      // taken from the label's 【】 where none is given or the location tells a step.
      const english = CHINA_POST_LABELS.has(reported.key) && parsed.description
        ? chinaPostRelayedRow(parsed.description, parsed.location ?? '', recipientCountry(shipment)) : undefined;
      if (english) {
        const named = place(english.place);
        parsed.description = english.description;
        if (english.stage) parsed.stage = english.stage;
        if (named) parsed.location = named;
        else delete parsed.location;
      }
      // The place such a leg writes after its wording is the location where 17TRACK gives none.
      const trailing = !english && !parsed.location && BRACKETED_PLACES.has(reported.key) ? trailingPlace(parsed.description ?? '') : undefined;
      if (trailing) Object.assign(parsed, { description: trailing.wording, location: trailing.place });
      const worded = parsed.location ? '' : place(SENTENCE_SITES.get(reported.key)?.(parsed.description ?? '') ?? '');
      if (worded) parsed.location = worded;
      const day = undatedClock(raw) ?? (usps ? dayAlone(raw) ?? (USPS_UNPLACED.test(text(raw.location)) ? facilityWall(raw) : null)
        : (brt && BRT_ROUND.test(text(raw.description).trim())) || (fedex && FEDEX_PICKUP.test(text(raw.description).trim())) ? dayAlone(raw) : null);
      if (day) {
        const local: CarrierEvent = { ...parsed, local_time: day };
        delete local.time;
        events.push(local);
        latest.see(day, false);
        continue;
      }
      if (wall && (abroad.has(index) || arrived || accepted !== undefined || shiprocket || anjunExpress || neighbourExpress || purolator || hywl || firstLineAbroad || posted || sent !== undefined || sending !== undefined || alibabaAbroad !== undefined || located !== undefined
        || juxiAbroad !== undefined || mexican !== undefined || copied !== undefined || japanCountry !== undefined || korean !== undefined || dhlAbroad !== undefined || jiayou !== undefined) && !zone) {
        // A scan NZ Post dated abroad or India Post or China Post relays from the destination's post, a DPD China row its place does not date, or an origin post's that Correos, Correios, USPS or La Poste relays, or a
        // local carrier's that Juxi Express or Alibaba.com relays or DHL Paket's abroad, in a country on several clocks, a Shiprocket row outside India, an Anjun Express row at a place
        // not found, a Neighbour Express or Purolator row whose place names no province, a Huiyi Logistics or FIRST LINE row outside China or a Correos de México office off central time, keeps its description as a wall time.
        const local: CarrierEvent = { ...parsed, local_time: wall };
        delete local.time;
        events.push(local);
        latest.see(wall, false);
        continue;
      }
      const unplaced = wall !== null && !placed?.isValid;
      latest.see(wall ?? String(raw.time_iso ?? raw.time_utc).slice(0, 19), unplaced, daiPost ? 'DAI Post' : undefined);
      // With no zone for the facility it is a wall time, counted like a row without a date.
      // An India Post airport row is counted the same way, but the scans before it still say where the parcel is.
      if (unplaced || misdatedAirportRow(name, raw)) undated++;
      // A clock read on a zone 17TRACK did not give names it, as a deduced clock does; UTC's needs no name.
      else events.push(placed && chosen && chosen.zone !== 'UTC' ? { ...parsed, time_zone: chosen.zone, time_zone_basis: chosen.basis } : parsed);
    }
  }
  latest.check();
  if (count === 0 && isRecord(shipment.latest_status) && shipment.latest_status.status === 'NotFound') {
    throw new NotFoundError(SOURCE);
  }
  const answer = result(genericAcceptances(returnLegsInTransit(events)), SOURCE);
  return { ...answer, ...carrierEstimate(shipment, answer.current_stage), ...(undated ? { undated_event_count: undated } : {}),
    ...parcelFacts(shipment, answer.events),
    ...universalCarrierHints(providers.map((provider) =>
    isRecord(provider) && isRecord(provider.provider) ? seventeenTrackLegName(provider.provider) : undefined), number),
    ...localPartner(shipment, number) };
}

export interface SeventeenTrackOptions {
  trawl?: TrawlClient | null;
  fetcher?: typeof fetch;
  recorder?: StepRecorder;
  timeoutMs?: number;
}

/** Below this, a second browser lookup cannot finish: one takes seconds even when 17TRACK answers at once. */
const MIN_CARRIER_LOOKUP_MS = 5_000;

/** `read` lists 17TRACK's keys of the carriers a reply without a result is about. */
type Outcome = { result: CarrierResult } | { error: unknown, read?: readonly number[] };

const settled = (outcome: Outcome): CarrierResult => {
  if ('error' in outcome) throw outcome.error;
  return outcome.result;
};

/** The carriers of the matching shipment: those whose history it holds, or else the one 17TRACK picked. */
function carriersRead(payload: unknown, number: string): number[] {
  const shipments = isRecord(payload) && Array.isArray(payload.shipments) ? payload.shipments : [];
  return shipments.filter((entry): entry is Record<string, unknown> => isRecord(entry) && entry.number === number).flatMap((entry) => {
    const tracking = isRecord(entry.shipment) ? entry.shipment.tracking : null;
    const providers: unknown[] = isRecord(tracking) && Array.isArray(tracking.providers) ? tracking.providers : [];
    return providers.length ? providers.map((leg) => isRecord(leg) && isRecord(leg.provider) ? leg.provider.key : null) : [entry.carrier];
  }).filter((key): key is number => typeof key === 'number');
}

/**
 * Whether 17TRACK's own detection left the carrier out: no history, still
 * polling when the page settled, or only other carriers' scans, even if none
 * of them is usable or 17TRACK refuses guests that carrier.
 */
function missesCarrier(outcome: Outcome, keys: readonly number[]): boolean {
  if ('error' in outcome) {
    const { error } = outcome;
    if (error instanceof NotFoundError || error instanceof SeventeenTrackNoHistoryError
      || (error instanceof SeventeenTrackLookupError && error.reason === 'lookup_pending')) return true;
    // Not after a latest scan without an instant: the carrier's own, older scans must not stand in for it.
    return error instanceof NoHistoryError && !outcome.read?.some((key) => keys.includes(key));
  }
  return !outcome.result.events?.some(({ reporting_carrier_key: key }) => typeof key === 'number' && keys.includes(key));
}

export class SeventeenTrackTracker {
  constructor(readonly options: SeventeenTrackOptions = {}) {}

  /**
   * `carrier` is the catalog carrier the parcel is filed under. When 17TRACK's own
   * detection finds no history, is still polling, or picks only other carriers,
   * the lookup is asked again for that carrier, as a visitor picks one on the page. That answer wins
   * when it has at least as many dated scans. While 17TRACK still reads that carrier, a lookup whose
   * detection found nothing ends as pending.
   */
  async fetch(trackingNumber: string, budgetMs = this.options.timeoutMs ?? 30_000, signal?: AbortSignal, postcode: string | null = null,
    carrier: string | null = null): Promise<CarrierResult> {
    const number = numberOf(trackingNumber);
    postcode = postcode?.trim().replace(/\s+/g, ' ').toUpperCase() || null;
    if (postcode && (postcode.length < 2 || postcode.length > 15 || !/^[A-Z0-9]+(?:[ -][A-Z0-9]+)*$/.test(postcode))) {
      throw new InvalidInputError(SOURCE, '17TRACK delivery postcode has an invalid format');
    }
    const keys = seventeenTrackCarrierKeys(carrier);
    return runSteps({ carrier: SOURCE, budgetMs, signal, recorder: this.options.recorder }, [{
      id: 'trawl',
      run: async ({ remainingMs, signal }) => {
        const started = performance.now();
        const detected: Outcome = await this.lookup(number, postcode, null, remainingMs, signal)
          .catch((error: unknown) => ({ error }));
        const left = remainingMs - (performance.now() - started);
        if (!keys || !missesCarrier(detected, keys) || left < MIN_CARRIER_LOOKUP_MS || signal.aborted) return settled(detected);
        try {
          const hinted = settled(await this.lookup(number, postcode, keys[0], left, signal));
          const dated = datedScans(hinted).length;
          if (dated > 0 && ('error' in detected || dated >= datedScans(detected.result).length)) return hinted;
        } catch (error) {
          // 17TRACK is still reading the carrier: the next check comes back for it, where "no history" would put it off.
          if ('error' in detected && isSeventeenTrackLookupError(error) && error.reason === 'lookup_pending') throw error;
          // Otherwise the carrier's own answer adds nothing; the first one stands.
        }
        return settled(detected);
      },
    }]);
  }

  /** One page load, with 17TRACK's carrier `key` chosen or left to its detection. */
  private async lookup(number: string, postcode: string | null, key: number | null, remainingMs: number, signal: AbortSignal): Promise<Outcome> {
    const capture: CaptureSpec = {
      source: SOURCE, apiUrl: API_URL, budgetMs: remainingMs, fetcher: this.options.fetcher, signal,
      url: `https://t.17track.net/en#nums=${number}${key ? `&fc=${key}` : ''}${postcode ? `&trawl-postcode=${encodeURIComponent(postcode)}` : ''}`,
    };
    const page = await loadCapture(this.options.trawl ?? null, capture);
    let pending: Outcome | undefined;
    for (const body of capturedBodies(page, capture)) {
      let payload: unknown;
      try {
        payload = JSON.parse(body);
        // Old browser-service builds ignore the private input marker. Never
        // report that a supplied postcode was tried without a bound request,
        // unless the reply's form has no postcode field to take it.
        const submitted = page.capturedResponses.some(entry => entry.body === body && entry.postcodeSubmitted === true);
        if (postcode && !submitted && offersPostcode(payload, number)) {
          try { return { result: parse17TrackResponse(payload, number) }; }
          catch (error) {
            if (error instanceof InputRequiredError || error instanceof SeventeenTrackNoHistoryError) {
              throw new TransportError(SOURCE, '17TRACK browser service did not submit the delivery postcode', { reason: 'postcode_not_submitted' });
            }
            throw error;
          }
        }
        return { result: parse17TrackResponse(payload, number, postcode) };
      } catch (error) {
        // Continue past polling replies and unrelated/demo numbers, but retain
        // the latest structured failure if no matching history follows.
        if (isSeventeenTrackLookupError(error) || error instanceof IndeterminateError || error instanceof NotFoundError || error instanceof SchemaError
          || error instanceof InputRequiredError || error instanceof TransportError) pending ??= { error, read: carriersRead(payload, number) };
      }
    }
    return pending ?? { error: captureFailure(page, capture) };
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SeventeenTrackTracker({
    trawl: environment.trawl, fetcher: environment.fetcher, recorder: environment.recorder,
  });
  return {
    id: SOURCE,
    steps: ['trawl'],
    track: (input, context) => tracker.fetch(input.number, context?.budgetMs, context?.signal, input.postcode, input.carrier),
  };
};
