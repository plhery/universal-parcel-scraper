import { DateTime, IANAZone } from 'luxon';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { USPS_ROUTING_BARCODE, uspsPackageIdentifier } from '../../core/detection/usps.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { calendarDay, canadaProvinceTimeZone, countryCode, isoTime, usStateTimeZone } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { readLateAcceptances } from '../../providers/shared/acceptance.js';
import { countryZones, hasSeveralClocks, mainZone } from '../../places/zones.js';
import { cttExpressRelayZone } from '../ctt-express/clock.js';
import { DHL_PAKET_ROW, DHL_PAKET_ZONE } from '../dhl/paket-rows.js';
import { readAgentAfterRelease } from '../four-px/customs.js';
import { hualeiLeftAt } from '../gzyl/usps-rows.js';
import { isJAndTGermanyCopy, J_AND_T_GERMANY_DEPOT, jAndTGermanyCopyTime, jAndTGermanyDepotTowns, withoutJAndTGermanyNeighbour } from '../j-and-t-de/copies.js';
import { isMicroExpressCopy } from '../micro-express/copies.js';
import { kennedyCustomsInUtc } from '../ock-cn/clock.js';
import { jsExpressChinaClock, jsExpressEmileClock, jsExpressJapanClock, jsExpressLandmarkRecordClock, jsExpressLaPosteClock, jsExpressSeaNoteClock, relaysEmile } from './clock.js';
import { imileReceiver } from '../imile/parser.js';
import { readImileStationReturns } from '../imile/status.js';
import { IMILE_RECEIVER, LIST_PLACE, RECEIVER } from './identity.js';
import { isJsExpressDepotReceipt, isJsExpressGap, jsExpressShownEnglish, jsExpressStage, readJsExpressDepotReturns } from './status.js';
import { SWIFTX_DOOR } from '../swiftx/status.js';
import { uspsScanZone } from '../usps/clock.js';
import { isUspsRedeliveryReminder } from '../usps/status.js';

export const PROVIDER = 'JS Express';
// A reply is a few kilobytes; five hundred rows stay under 256 kB.
export const JS_EXPRESS_MAX_BYTES = 256 * 1024;

// JSE, two letters, ten digits and YQ; FBA comes before the two letters on its line to Amazon's warehouses.
const NUMBER = /^JSE(?:FBA)?[A-Z]{2}\d{10}YQ$/;
// The waybill without its J: iMile's tracker knows a parcel JS Express handed it by this.
const WITHOUT_J = /^SE[A-Z]{2}\d{10}YQ$/;
// A shop's order number, letters then digits, which the lookup answers with the waybill it belongs to. Other
// forwarders' YQ waybills and bare runs of digits are not taken for one.
const ORDER_NUMBER = /^(?!JSE)[A-Z]{2,8}\d{6,20}$/;
// JCH's references, JCHSG and thirteen digits: JCH books some parcels with JS Express under them.
const JCH_REFERENCE = /^JCHSG\d{13}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// The lookup's answer for a number it does not know.
const NOT_FOUND = '未获取到任何数据';
// The answer the lookup prints, before its own, to a request that does not come from the tracking page.
const REFUSED = '非法请求';
const REFUSAL = /^\s*\{\s*"code"\s*:\s*1\s*,\s*"message"\s*:\s*"非法请求"\s*\}(?=\s*\{)/;
// The image captcha the Chinese page's lookup asks for, should this one ask it too.
const CAPTCHA = /验证码/;
// A firewall or bot check's page, which can come back with HTTP 200.
const BLOCKED = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access denied)|g-recaptcha|geetest/i;
// A run of nine or more digits, with the separators phone numbers are written with; a date stays.
const PHONE = /(?<![A-Z\d])(?!\d{4}-\d{2}-\d{2}(?!\d))\+?\d(?:[\s().-]{0,2}\d){8,}(?![A-Z\d])/gi;
// J&T Express Germany's delivered row naming the neighbour who took the parcel: "Der Name des Nachbarn ist【SAMPLE】.".
const NEIGHBOUR_NAME = /\bDer Name des Nachbarn ist\s*【([^】]*)/u;
// The label a phone number followed, left at the end without it: "，当地电话：" (local phone), or "Local phone number:/".
const PHONE_LABEL = /[\s,，;；]*(?:(?:当地|联系)?电话|(?:local\s+)?(?:tel(?:ephone)?|phone(?:\s+number)?))\s*[:：]\s*\/?\s*$/i;
// The phone of the local courier that holds a parcel, as its notice gives it: "当地电话：0000000/000000，邮箱：…".
const LOCAL_PHONE = /当地电话\s*[:：]\s*(\+?\d[\d\s()./-]*\d)/u;
// The name after a courier's delivery clause: "signed by A SAMPLE PERSON", "Signature: SAMPLE", but not FedEx's
// "Signature Service not requested." after a parcel left at the door.
const RECEIVER_NAME = /\b(?:(?:(?:signed|received|collected|accepted)(?:\s+for)?\s+by|signatory)\b\s*[:：]?|signature\s*[:：])\s*(\S.*)$/i;
// The place a destination courier's wording ends with, as "Delivered (Sample Town, ON)".
const PLACE = /\s*\(([^()]{1,120})\)$/;
// Straightship, the Canadian courier, names itself in its station rows and its delivery attempts.
const STRAIGHTSHIP = /straightship/i;
// Straightship's first rows on its own page, copied in the same words and without a place: its record of the parcel's
// data and the hand-over to it, days before one of its stations scans the parcel.
const STRAIGHTSHIP_RECORD = /^(?:package information is created in the system|handed over to the last-mile carrier)$/i;
// A town and the code of its province or state, as a courier's wording ends with them.
const PROVINCE = /,\s*([A-Z]{2})$/;
// USPS's scans, relayed from three feeds: to the minute with the town, state and postal code, on the town's clock, to
// the second at bare towns on UTC's, or to the second at places written with their state, on those places' clocks.
const USPS = /\busps\b/i;
// USPS's rows that do not name it: its label, the delivering office's arrival, its transit between facilities ("In
// Transit to Next Facility", or with its forecast, "In Transit, Arriving On Time"), the round, the delivery, a missed
// delivery's notice and the reminder that follows it, an address it could not deliver to, the next round it books and
// the return it starts.
const USPS_WORDING = /^(?:shipping label created|arrived at post office|in transit(?: to next facility|, arriving (?:on time|late)\b)|out for delivery|delivered\b|notice left\b|delivery attempted\b|available for pickup|reminder to schedule redelivery|redelivery scheduled\b|insufficient address$|no such number$|addressee unknown$|return to sender processed$)/i;
// A town and its state, with or without the postal code, as USPS's feed to the minute writes its places.
const STATE = /,\s*[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?$/;
// USPS's places as the feed to the second on their clocks writes them: a town and its state after a comma alone or a
// dash, "Town,ST" and "TOWN - ST", and any of its places before the country, "TOWN - ST - US".
const TOWN_STATE = /^([^,]+?)(?:,| - )([A-Z]{2})$/;
const US_PLACE = / - US$/;
// Canada Post's scan relayed with its town before the wording, "SAMPLE TOWN,Item processed", at "SAMPLE TOWN,ON".
const CANADA_POST_TOWN = /^([^,]+),\s*([A-Z]{2})$/;
// The offset a row states, as "+02:00".
const OFFSET = /^[+-]\d{2}:\d{2}$/;
// A row's code, as "OIT" or "DSD".
const CODE = /^[A-Z]{2,4}$/;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** The number as the lookup takes it: a waybill given without its J gets it back. */
function asLookedUp(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  return WITHOUT_J.test(number) ? `J${number}` : number;
}

/** A number recognition asks about: a JS Express waybill, or a JCH reference, which the catalog offers JS Express for. */
export function normalizeJsExpressRecognizable(raw: string): string {
  const number = asLookedUp(raw);
  if (!NUMBER.test(number) && !JCH_REFERENCE.test(number)) {
    throw new InvalidInputError(PROVIDER, 'JS Express recognizes its waybills and JCH\'s references');
  }
  return number;
}

/** A JS Express waybill number, or a shop's order number the lookup answers with its waybill. */
export function normalizeJsExpressNumber(raw: string): string {
  const number = asLookedUp(raw);
  if (!NUMBER.test(number) && !ORDER_NUMBER.test(number)) {
    throw new InvalidInputError(PROVIDER, 'JS Express takes its waybills, JSE, two letters (FBA and two on its Amazon line), ten digits and YQ, and shops\' order numbers');
  }
  return number;
}

/**
 * A row's wording and place. The place is the page's 【…】 label, which a
 * destination courier's wording repeats with its province, "(Sample Town,
 * ON)": the wording then loses it and the place takes it. Canada Post's wording
 * relayed with its town in front loses the town its place names. A label without a
 * letter, such as "1", or the tracker's "Array", names no place. The wording
 * a row is staged by loses phone numbers with the label before them, and a
 * delivery's the clause naming who took it, as iMile's receiver type or the
 * neighbour J&T Express Germany names. With `whole`, the wording the reader
 * sees, they stay; a phone's label with no phone after it goes from both.
 */
export function jsExpressScan(status: string, address: string, { whole = false } = {}): { description: string; location: string } {
  const wording = clean(status, 300);
  let description = clean(whole ? wording : withoutJAndTGermanyNeighbour(wording).replace(IMILE_RECEIVER, ''));
  let location = clean(address, 120);
  const place = PLACE.exec(description);
  if (place && location && clean(place[1]).toLowerCase().startsWith(location.toLowerCase())) {
    description = description.slice(0, place.index);
    location = clean(place[1], 120);
  }
  const [, town, province] = CANADA_POST_TOWN.exec(location) ?? [];
  if (town && province && canadaProvinceTimeZone(province) && description.toLowerCase().startsWith(`${town.toLowerCase()},`)) {
    description = clean(description.slice(town.length + 1));
    location = `${town}, ${province}`;
  }
  if (!whole && /^delivered\b/i.test(description)) description = description.replace(RECEIVER, '');
  // One export step can come twice at one second, at "China" and at "中国".
  const site = clean(location.replace(PHONE, '')).replace(/^中国$/, 'China');
  return { description: clean(whole ? description : description.replace(PHONE, '')).replace(PHONE_LABEL, '').replace(/[\s,，;；:：-]+$/, ''),
    location: /\p{L}/u.test(site) && site !== LIST_PLACE ? site : '' };
}

/** Who took a delivered parcel, as a row's whole wording names them: iMile's receiver type, J&T Express Germany's neighbour or a courier's clause. */
export function jsExpressReceiver(wording: string): string {
  const named = imileReceiver(wording) || clean(NEIGHBOUR_NAME.exec(wording)?.[1], 120);
  if (named) return named;
  if (!/^delivered\b/i.test(wording)) return '';
  return clean(RECEIVER_NAME.exec(wording)?.[1]?.replace(/[\s.。]+$/, ''), 120);
}

/** A row's clock: the scanning site's wall clock to the second, with no zone. */
function wallClock(stamp: string): string {
  const match = CLOCK.exec(stamp);
  const local = match ? `${match[1]}T${match[2]}` : '';
  // Parsing in UTC checks the calendar digits only; the wall clock keeps no offset.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  // Luxon rolls 24:00:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'JS Express returned an invalid scan time');
  }
  return local;
}

// Hong Kong as JS Express's rows without an address name it: China's town "xianggang", in the province "香港".
const HONG_KONG = /^(?:xianggang|香港)$/i;
// The sorting at origin as JS Express words it on a row that states no country: the scans around it are in China.
const ORIGIN_SORTING = /^Domestic sorting (?:has begun|is in progress|is complete)\b/i;

/**
 * The place of a row without an address: the town and country the reply gives beside it, as JS Express's own rows
 * at origin have them ("Quanzhou", CN), or China alone. The province is left out: it can be the wrong one, as
 * Guangzhou for Dongguan. A row of the destination's country names no town but the parcel's own. "Domestic sorting"
 * is China's, which a reader abroad would take for their own country's.
 */
function statedTown({ city, state, country: stated, description }: { city: string; state: string; country: string | null; description: string },
  destination: string | null): string {
  if (!stated) return destination !== 'CN' && ORIGIN_SORTING.test(description) ? 'China' : '';
  if (stated === destination) return '';
  if (stated === 'CN' && [city, state].some((name) => HONG_KONG.test(name))) return 'Hong Kong';
  // A town in one case, or in two words run together, as "chengdu" and "GuangZhou".
  if (/\p{L}/u.test(city)) return `${/^[a-z]+$/i.test(city) ? city[0]!.toUpperCase() + city.slice(1).toLowerCase() : city}, ${stated}`;
  return stated === 'CN' ? 'China' : '';
}

/** Whether the courier's wording gave the row its place, a town and a Canadian province. */
function canadianTown(location: string, label: string): boolean {
  const spaced = (text: string): string => text.toLowerCase().replace(/,\s*/g, ', ');
  return spaced(location) !== spaced(label) && Boolean(canadaProvinceTimeZone(PROVINCE.exec(location)?.[1]));
}

/**
 * The zone a row's wall clock keeps, where the row settles it. A row at a
 * place in mainland China is on Beijing time, JS Express's and its line's
 * warehouse, sorting and export rows alike; a flight's departure filed there
 * keeps its wall clock. In a history that names Straightship, its rows are on
 * UTC, as its own page writes them: those that name it, those whose wording
 * ended with a town and a Canadian province, and its record of the parcel's
 * data. USPS's scans relayed to the second are on UTC too, and in a history
 * that has them, so are USPS's other rows given to the second or at a place
 * without a state: the delivering office's arrival, the round, the delivery
 * and the rest that do not name USPS, and those that came on a whole minute.
 * In a history that places one of USPS's rows at "Town,ST", "TOWN - ST" or a
 * place before " - US", USPS's rows are on their place's clock instead, labels
 * included. Micro Express's rows, copied once it delivers in Australia, are on
 * UTC, whatever their place. In a history that relays Emile, its scans are on
 * Toronto's clock, whatever depot they name: its own feed states that offset for each.
 * A row at a place written in Japanese is on Japan's clock, whatever its offset.
 * JS Express's notes on its sea line are on Beijing's, wherever they are placed (`jsExpressSeaNoteClock`).
 * La Poste's transit scans to the second are on UTC (`jsExpressLaPosteClock`).
 * Landmark Global's record of the data at Liège Airport is on Belgium's (`jsExpressLandmarkRecordClock`).
 * Asendia's label at Hong Kong is on UTC. The customs row at Kennedy, on a line to Canada, is on UTC (`kennedyCustomsInUtc`).
 * DHL Paket's rows in its own words, without a place or at Germany alone, are on Germany's, its notice of the sender's data before the flight among them.
 * Null otherwise: airports' codes, other rows without a place and other
 * couriers' rows.
 */
function scanZone(local: string, description: string, location: string, label: string, straightship: boolean, uspsFeed: UspsFeed,
  emile: boolean): string | null {
  if (isMicroExpressCopy(description) || kennedyCustomsInUtc(description, location)) return 'UTC';
  const sea = jsExpressSeaNoteClock(description);
  if (sea) return sea;
  const toronto = jsExpressEmileClock(description, emile);
  if (toronto) return toronto;
  if ((!location || countryCode(location) === 'DE') && DHL_PAKET_ROW.test(description)) return DHL_PAKET_ZONE;
  if (straightship && (STRAIGHTSHIP.test(description) || canadianTown(location, label)
    || (!location && STRAIGHTSHIP_RECORD.test(description)))) return 'UTC';
  const usps = isUsps(description);
  if (uspsFeed === 'town' && usps) return uspsScanZone(uspsPlace(location)) ?? jsExpressChinaClock(description, location) ?? null;
  const seconds = !local.endsWith(':00');
  if (USPS.test(description) && seconds) return 'UTC';
  if (uspsFeed === 'utc' && usps && (seconds || !STATE.test(location))) return 'UTC';
  return jsExpressChinaClock(description, location) ?? jsExpressJapanClock(location)
    ?? jsExpressLaPosteClock(local, description, location) ?? jsExpressLandmarkRecordClock(description, location)
    ?? (ASENDIA_LABEL.test(description) && ASENDIA_SITE.test(location) ? 'UTC' : null);
}

/**
 * GOFO's rows at one of its sites' three-letter codes, as its regional agency in Marseille, "MSL": the code
 * is GOFO's, not an airport's, and on a parcel to a country of one clock the row is on that clock, as GOFO's
 * own rows of the same scans are. Null otherwise.
 */
function gofoSiteZone(description: string, location: string, country: string | null): string | null {
  if (!country || !/\bGOFO\b/i.test(description) || !/^[A-Z]{3}$/i.test(location) || hasSeveralClocks(country)) return null;
  return mainZone(country);
}

/** Whether a row is USPS's, by its name or its wording. */
const isUsps = (description: string): boolean => USPS.test(description) || USPS_WORDING.test(description);

/** A place of USPS's feed on its places' clocks as USPS writes it, "TOWN, ST" for "TOWN - ST - US". */
const uspsPlace = (location: string): string => location.replace(US_PLACE, '').replace(TOWN_STATE, '$1, $2');

/**
 * USPS's feed to the second in a history that names USPS: on the clocks of its places when one of USPS's rows, named or
 * not, is at a place written that feed's way, which the feed on UTC never does; else on UTC.
 */
type UspsFeed = 'utc' | 'town' | null;

function uspsFeedOf(scans: readonly { local: string; description: string; location: string }[]): UspsFeed {
  const named = scans.filter((scan) => USPS.test(scan.description));
  if (named.length && scans.some(({ description, location }) => isUsps(description)
    && (US_PLACE.test(location) || usStateTimeZone(TOWN_STATE.exec(location)?.[2])))) return 'town';
  return named.some((scan) => !scan.local.endsWith(':00')) ? 'utc' : null;
}

/**
 * The zone each of JS Express's rows keeps as its own history reads it (`scanZone`), for a provider that relays the
 * rows with the offset JS Express states: USPS's feed to the second and the destination courier's record of the data
 * (`partnerRecordInUtc`), labelled with the destination's offset, are on UTC. Each row is its wall clock, its wording
 * and its place, as the tracker gives them; null where the row's reading settles no zone.
 */
export function jsExpressRowZones(rows: readonly { local: string; status: string; address: string }[]): (string | null)[] {
  const scans = rows.map(({ local, status, address }) => ({ local, label: clean(address, 120), ...jsExpressScan(status, address) }));
  const straightship = scans.some((scan) => STRAIGHTSHIP.test(scan.description));
  const uspsFeed = uspsFeedOf(scans);
  const emile = relaysEmile(scans.map((scan) => scan.description));
  return scans.map((scan) => {
    const { local, description, location, label } = scan;
    if (!description) return null;
    return partnerRecordInUtc(scan, scans) ? 'UTC' : scanZone(local, description, location, label, straightship, uspsFeed, emile);
  });
}

/**
 * The destination's clock for a row without a place, or placed at the
 * destination's country code alone, when the destination keeps one clock and
 * the offset the row states is that clock's at the row's wall clock: the
 * destination courier's and post's rows, relayed from another country's post or
 * not. A row at +00:00, where none of the destination's clocks ever is, is on
 * UTC: the destination courier's record of the merchant's data, as that
 * courier's own tracker clocks it. Other rows' offsets are not read:
 * Straightship's carry China's, and the airports' can be another country's.
 */
function destinationInstant(local: string, offset: string, country: string | null): string | null {
  if (!country || !OFFSET.test(offset)) return null;
  const stated = DateTime.fromISO(local + offset, { setZone: true });
  if (!stated.isValid) return null;
  const zone = hasSeveralClocks(country) ? null : mainZone(country);
  if (zone && stated.setZone(zone).toFormat("yyyy-MM-dd'T'HH:mm:ss") === local) return stated.toISO({ suppressMilliseconds: true });
  // A clock that keeps +00:00 in winter, as London's, can be stated at it in summer.
  const zones = zone ? [zone] : countryZones(country);
  const neverUtc = zones.length > 0
    && zones.every((clock) => [0, 6].every((month) => IANAZone.create(clock).offset(Date.UTC(stated.year, month, 1)) !== 0));
  return offset === '+00:00' && neverUtc ? stated.toISO({ suppressMilliseconds: true }) : null;
}

// JS Express's steps of the last mile in the US, from the label to the regional hub, are placed at "US" and state New York's
// summer offset all year, as its rows at an airport do ("JFK" at -04:00 in December): their digits are New York's.
const usStepZone = (offset: string, location: string, country: string | null): string | null =>
  country === 'US' && location.toUpperCase() === 'US' && offset === '-04:00' ? 'America/New_York' : null;

// The origin hub printing the label a second time, in the minute it processes and weighs the parcel.
const REPRINTED = /^reprint label$/i;
// The steps of the courier abroad that JS Express adds 72, 144, … hours after the hand-over (`is_add`), scanned or not.
const COURIER_STEPS = /^(?:local courier (?:has received the parcel|in transshipment)|being processed at local sorting center|sorting completed, awaiting transshipment|arrived at local delivery point|en route to delivery point)\.?$/i;
// The steps it writes at origin and in the customs warehouse the same way, without a place: the departure from origin, the
// transit centre 48 hours after it and the way to the airport 48 hours later, the allocation 48 hours after the warehouse's
// outbound scan, the customs agent's queue 48 hours after the notice of arrival, and the count of the cargo 72 and 144
// hours after the import release.
const ORIGIN_STEPS = /^(?:item departed from origin|arrive at transit center|start on-site transportation and shipment|domestic allocation has begun)\.?$/i;
const CLEARANCE_STEPS = /^(?:the customs clearance agent is queuing up to pick up the goods|the cargo tally in the supervis(?:ed|ion) warehouse (?:is in progress|has been completed))\.?$/i;
// The scans that settle where the parcel really was.
const AT_WAREHOUSE = /^item (?:has been collected|inbound in sorting center|outbound in sorting center)\.?$/i;
const SENT_OUT = /^item outbound in sorting center\.?$/i;
const EXPORTED = /^(?:released from export customs|item flight departure)\.?$/i;
const RELEASED = /^(?:the goods have been picked up abroad|released from import customs|prepared for last mile handover|delivery to local courier)\.?$/i;

/**
 * Whether the parcel's own scans contradict a step JS Express wrote without a place: a step at origin before the
 * warehouse sent the parcel out or after its export, or one in customs once the goods were picked up or released.
 */
function contradicted(step: { local: string; description: string }, scans: readonly { local: string; description: string }[]): boolean {
  const by = (scan: RegExp) => scans.some((other) => other.local <= step.local && scan.test(other.description));
  if (ORIGIN_STEPS.test(step.description)) return by(EXPORTED) || (scans.some((scan) => AT_WAREHOUSE.test(scan.description)) && !by(SENT_OUT));
  return CLEARANCE_STEPS.test(step.description) && by(RELEASED);
}

/**
 * The rows a provider relays from JS Express that its own history leaves out: a step without a place that the parcel's
 * scans contradict. Each row is its wall clock, its wording and its place, as the tracker gives them.
 */
export function jsExpressContradictedRows(rows: readonly { local: string; status: string; address: string }[]): boolean[] {
  const scans = rows.map(({ local, status, address }) => ({ local, ...jsExpressScan(status, address) }));
  return scans.map((scan) => !scan.location && contradicted(scan, scans));
}

// The destination courier's record of the parcel's data, which the tracker files without a place.
const PARTNER_RECORD = /^data received$/i;

/**
 * Whether a row is the destination courier's record of the parcel's data on UTC, though it states the destination's
 * offset: the courier's own tracker gives the same record at that instant, a minute after the sorting centre in China
 * scans the parcel in, and at the stated offset it would come before that scan. A record listed again hours later to
 * the second is the same one on the destination's clock.
 */
function partnerRecordInUtc(scan: { local: string; description: string; location: string }, scans: readonly { local: string; description: string; location: string }[]): boolean {
  if (scan.location || !PARTNER_RECORD.test(scan.description)) return false;
  const at = Date.parse(`${scan.local}Z`);
  return !scans.some((other) => {
    const later = (at - Date.parse(`${other.local}Z`)) / 1000;
    return !other.location && PARTNER_RECORD.test(other.description) && later > 3500 && later < 3 * 3600 + 5 && Math.abs(later - Math.round(later / 3600) * 3600) <= 5;
  });
}

// GOFO's record of its label, made in China before the parcel reaches the US.
const US_LABEL = /^shipping label created$/i;
// Asendia's record of its label, filed in Hong Kong on UTC: a minute after the sorting centre scans the parcel in.
const ASENDIA_LABEL = /^label creation$/i;
const ASENDIA_SITE = /^asendia hong kong$/i;

// An airport's code as a row's whole place.
const AIRPORT = /^[A-Z]{3}$/;
// The clocks of the contiguous United States, where the couriers JS Express hands US parcels to work.
const US_CLOCKS = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles'];
/** Whether one of these zones shows an offset at a wall clock. */
const keepsClock = (local: string, offset: string, zones: readonly string[]): boolean => {
  const stated = DateTime.fromISO(local + offset, { setZone: true });
  return stated.isValid && zones.some((zone) => stated.setZone(zone).toFormat("yyyy-MM-dd'T'HH:mm:ss") === local);
};

/**
 * The instant of a row whose own fields settle that the offset it states is its place's. A row without a place that
 * names its country, when that country keeps one clock and the offset is that clock's: JS Express's collection and
 * outbound sorting can come with an empty address beside China's country, province and offset. A flight filed in China
 * keeps its wall clock there too. On a parcel a private courier delivers in the US (`usCouriers`), that courier's rows,
 * GOFO's, SpeedX's or YWE's without a country and SwiftX's with a state's code, state the offset its own tracker gives
 * the same scans, at a bare town or no place at all. JS Express's rows at US airports state other cities' offsets, as
 * do USPS's.
 */
function ownInstant(row: { local: string; offset: string; country: string | null; state: string; description: string; location: string },
  placeless: boolean, usCouriers: boolean): string | null {
  const { local, offset } = row;
  if (!OFFSET.test(offset)) return null;
  let zones: readonly string[] = [];
  if (usCouriers && (!row.country || row.country === 'US')) {
    const state = usStateTimeZone(row.state);
    if (row.country) zones = state ? [state] : [];
    else if (!AIRPORT.test(row.location)) zones = US_CLOCKS;
  } else if (placeless && row.country && !hasSeveralClocks(row.country) && jsExpressChinaClock(row.description, row.country) !== null) {
    const zone = mainZone(row.country);
    zones = zone ? [zone] : [];
  }
  return keepsClock(local, offset, zones) ? DateTime.fromISO(local + offset, { setZone: true }).toISO({ suppressMilliseconds: true }) : null;
}

/**
 * The time of J&T Express Germany's rows: their wall clock at the offset they state gives the instant J&T Express
 * Germany's own tracker gives the same scan, to the second, shown on Berlin's clock. Neither that wall clock nor
 * that offset is Germany's; read as Berlin's wall clock, its scans would come two hours early. A row JS Express adds
 * itself (`is_add`) without a place is at the offset it states too: China's, a whole number of hours after a real
 * scan, as the customs agent's queue 48 hours after a notice of arrival. Its notes on its sea line are on
 * Beijing's clock whatever offset they state (`jsExpressSeaNoteClock`).
 */
function statedInstant(local: string, offset: string, description: string, added: boolean): string | undefined {
  if (!OFFSET.test(offset)) return undefined;
  if (isJAndTGermanyCopy(description)) return jAndTGermanyCopyTime(local, offset);
  return added && !jsExpressSeaNoteClock(description)
    ? DateTime.fromISO(local + offset, { setZone: true }).toISO({ suppressMilliseconds: true }) ?? undefined : undefined;
}

/** An optional string a row can carry; anything else counts as none. */
const optional = (record: Record<string, unknown>, key: string): string => (typeof record[key] === 'string' ? clean(record[key], 16) : '');

/** An optional text field; anything but a string is a changed reply. */
function text(record: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = record[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `JS Express returned an invalid ${key}`);
  return clean(value, maxLength);
}

/**
 * The lookup's body as JSON. Without the tracking page as its referrer, the
 * lookup prints a refusal before its answer, which is dropped; a block page
 * in place of JSON is a challenge.
 */
export function jsExpressReply(body: string): unknown {
  if (!body.trim()) throw new IndeterminateError(PROVIDER, 'JS Express returned an empty reply');
  try {
    return JSON.parse(body.replace(REFUSAL, ''));
  } catch (cause) {
    if (BLOCKED.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'JS Express answered with a block page', { cause });
    throw new SchemaError(PROVIDER, 'JS Express returned a reply that is not JSON', { cause });
  }
}

/**
 * The destination courier's number, `trackNo`, and that courier when it works
 * in the country the parcel goes to and the catalog settles the number for it
 * at high confidence, or the number has a shape DHL Paket shares, its twelve
 * digits or JJD and sixteen, and the history holds DHL Paket's own rows. In
 * Austria 312 and eight digits are GLS's parcel number without its check digit.
 * The reply names no courier. A USPS routing barcode gives its package identifier.
 */
function handoff(waybill: Record<string, unknown>, number: string, country: string | null, descriptions: readonly string[]): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const compact = normalizeTrackingNumber(text(waybill, 'trackNo', 64)).toUpperCase();
  const reference = USPS_ROUTING_BARCODE.test(compact) ? uspsPackageIdentifier(compact) ?? '' : compact;
  if (!/^[A-Z0-9]{4,40}$/.test(reference) || reference === number) return {};
  const detected = detectCarrierMatch(reference);
  const named = detected.confidence === 'high' ? detected.carrier
    : detected.candidates.includes('dhl') && descriptions.some((description) => DHL_PAKET_ROW.test(description)) ? 'dhl'
      : country === 'AT' && /^312\d{8}$/.test(reference) ? 'gls-at' : undefined;
  const partner = named && named !== 'js-express' && country && CARRIER_DEFINITIONS[named]?.countries?.includes(country) ? named : undefined;
  return { ...(partner ? { delivery_carrier: partner } : {}), delivery_tracking_number: reference };
}

// The estimate the page shows, a day with or without a clock after it.
const ESTIMATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/;
// Straightship's round, "Package will be delivered before 9:00pm": a delivery or an attempt follows the same day.
const ROUND = /^Package will be delivered before \d{1,2}:\d{2} ?[ap]m$/i;

/** The day of the waybill's `estimateArriveTime`, whose clock, if any, names no zone. */
function estimateDay(waybill: Record<string, unknown>): string | null {
  const match = typeof waybill.estimateArriveTime === 'string' ? ESTIMATE.exec(clean(waybill.estimateArriveTime, 32)) : null;
  return match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
}

/** The day of Straightship's round, on the clock of the province its town is in. */
function roundDay(event: CarrierEvent): string | null {
  const zone = canadaProvinceTimeZone(PROVINCE.exec(String(event.location ?? ''))?.[1]);
  if (!zone || typeof event.time !== 'string' || !ROUND.test(event.description ?? '')) return null;
  const day = DateTime.fromISO(event.time, { setZone: true }).setZone(zone);
  return day.isValid ? day.toISODate() : null;
}

/**
 * The reply of the English tracking page's lookup `index.php?c=trace` for one
 * number: `code` 0 and the waybill, with the country it goes to, the
 * destination courier's number once it has one, and the scans newest first by
 * wall clock, each a date, a place, a wording, a code and an offset. An
 * unknown number gets `code` 1 and "未获取到任何数据,请提供有效单号!". A
 * shop's order number is answered with the waybill whose whole `orderNo` it
 * is, and that waybill becomes the canonical number. The delivery photos are
 * not read.
 */
/** Rows that send the parcel back to its sender, a site's name in 【】 before the wording or not. */
const SENDS_BACK = /\bil va être retourné à l'expéditeur\b|^return to sender(?: processed)?$|^undeliverable: back to sender\b|^shipment in return transit$|^en devolución$|^returning$|^die rücksendung wurde\b|(?:^|】) ?order delivery failed, returning to sender\b|-> your item was returned to the sender\b|^【return center】|\bshipped to ?【return center】|\bshipment returned to ?【|\bha llegado a return center\b|^item (?:has been returned and is enroute to the sender|being returned rescheduled for delivery next business day)\b|^the item being returned to the sender went out for delivery\b/;
/** JS Express's own note of a return, with no place: a day or more after the courier's words, or before any of them. */
const RETURN_NOTE = /^return to sender$/;
/** The stages a row on the way back to the sender shows as the return under way. */
const RETURN_LEG_STAGES: ReadonlySet<string> = new Set(['accepted', 'in_transit', 'customs', 'out_for_delivery', 'ready_for_pickup', 'failed_attempt']);

export function parseJsExpress(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizeJsExpressNumber(rawNumber);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'JS Express returned an invalid reply');
  if (payload.code !== 0) {
    const message = text(payload, 'message', 200);
    if (payload.code === 1 && message.startsWith(NOT_FOUND)) throw new NotFoundError(PROVIDER);
    if (message === REFUSED) throw new ChallengeError(PROVIDER, 'JS Express refused the lookup');
    if (CAPTCHA.test(message)) throw new ChallengeError(PROVIDER, 'JS Express asked for its captcha');
    throw new SchemaError(PROVIDER, 'JS Express returned an unexpected answer');
  }
  if (!Array.isArray(payload.data)) throw new SchemaError(PROVIDER, 'JS Express returned an invalid reply');
  const waybills = payload.data.map((waybill: unknown) => {
    if (!isRecord(waybill) || typeof waybill.jsWaybillNo !== 'string') throw new SchemaError(PROVIDER, 'JS Express returned a waybill without its number');
    return waybill;
  }).filter((waybill) => normalizeTrackingNumber(clean(waybill.jsWaybillNo, 64)) === number
    || (!NUMBER.test(number) && typeof waybill.orderNo === 'string' && normalizeTrackingNumber(clean(waybill.orderNo, 64)) === number));
  if (waybills.length !== 1) throw new SchemaError(PROVIDER, 'JS Express answered for another waybill');
  const waybill = waybills[0]!;
  const own = normalizeTrackingNumber(clean(waybill.jsWaybillNo, 64));
  const rows = waybill.tracking;
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'JS Express returned a waybill with invalid scans');
  // The page's script says "暂无轨迹数据" for a waybill without scans.
  if (!rows.length) throw new NoHistoryError(PROVIDER);
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'JS Express returned an oversized history');

  const destination = text(waybill, 'country', 60);
  const country = countryCode(destination);
  const seen = new Set<string>();
  const listed: { local: string; label: string; description: string; whole: string; location: string; offset: string;
    country: string | null; state: string; city: string; code: string | null; added: boolean }[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.date !== 'string' || typeof row.status !== 'string') throw new SchemaError(PROVIDER, 'JS Express history changed');
    const label = text(row, 'address', 200);
    const local = wallClock(clean(row.date, 32));
    const { description, location } = jsExpressScan(row.status, label);
    if (!description) throw new SchemaError(PROVIDER, 'JS Express returned a scan without wording');
    // A row can hold a bare number, such as "38", which says nothing of the parcel.
    if (/^\d{1,4}$/.test(description)) continue;
    // The wording as the tracker shows it, with who took the parcel and the courier's phone.
    const whole = jsExpressScan(row.status, label, { whole: true }).description;
    const key = JSON.stringify([local, location, whole]);
    if (seen.has(key)) continue;
    seen.add(key);
    const code = optional(row, 'code');
    // JS Express's own rows, written on its clock rather than scanned: `is_add` 1.
    const added = row.is_add === 1 || row.is_add === '1';
    listed.push({ local, label: clean(label, 120), description, whole, location, offset: optional(row, 'timeZone'),
      country: countryCode(optional(row, 'country')), state: optional(row, 'province'), city: optional(row, 'city'), code: CODE.test(code) ? code : null, added });
  }
  if (!listed.length) throw new NoHistoryError(PROVIDER);
  // The steps JS Express writes for the courier abroad on its own clock, which that courier's first scan can follow by days.
  // Its steps at origin and in customs stay unless the parcel's own scans contradict them.
  const kept = listed.filter((scan) => !REPRINTED.test(scan.description) && ((scan.location && scan.location.toUpperCase() !== country)
    || !(scan.added && COURIER_STEPS.test(scan.description)) && !contradicted(scan, listed)));
  const known = kept.length ? kept : listed;
  // A flight can be listed twice at the same second, at the airport's code and at the country's name alone: the airport's row stays.
  const scans = known.filter((scan) => !countryCode(scan.location) || !known.some((other) => other.local === scan.local
    && other.whole === scan.whole && AIRPORT.test(other.location)));

  const partner = handoff(waybill, number, country, scans.map((scan) => scan.description));
  // Straightship's rows are its own from the first, before a station names it: the waybill gives its number by then.
  const straightship = partner.delivery_carrier === 'straightship' || scans.some((scan) => STRAIGHTSHIP.test(scan.description));
  // USPS's feed to the second: on its towns' clocks when it writes them "Town,ST", else on UTC.
  const uspsFeed = uspsFeedOf(scans);
  // Emile, delivering in Canada, states Toronto's clock for each of its scans.
  const emile = relaysEmile(scans.map((scan) => scan.description));
  const privateUs = country === 'US' && partner.delivery_carrier !== 'usps' && !scans.some((scan) => USPS.test(scan.description));
  const usCouriers = privateUs && Boolean(partner.delivery_tracking_number);
  const receivers = new Map<CarrierEvent, string>();
  const depots = jAndTGermanyDepotTowns(scans.map((scan) => scan.whole));
  const events = scans.map((scan): CarrierEvent => {
    const { local, label, description, whole, location, offset, code, added } = scan;
    // A place that is the destination's country code alone names no place within it.
    const placeless = !location || location.toUpperCase() === country;
    // CTT Express's statuses come at the clock Chinese lines relay them on, whatever offset the row states.
    const ctt = cttExpressRelayZone(description, country === 'PT');
    const stated = ctt ? null : statedInstant(local, offset, description, added && placeless);
    const zone = stated ? null : ctt ?? (country && partnerRecordInUtc(scan, scans) ? 'UTC' : null) ?? scanZone(local, description, location, label, straightship, uspsFeed, emile)
      ?? gofoSiteZone(description, location, country) ?? usStepZone(offset, location, country);
    const time = stated ?? (zone ? isoTime(local, zone)?.iso
      : (placeless ? destinationInstant(local, offset, country) : null)
        ?? ownInstant(scan, placeless, usCouriers || (privateUs && !location && US_LABEL.test(description))));
    const staged = jsExpressStage(description, code);
    const english = jsExpressShownEnglish(description);
    const courier = LOCAL_PHONE.exec(whole)?.[1];
    const phones = courier ? [courier] : whole.match(PHONE) ?? [];
    // The place a reader sees: the town the reply gives beside an empty address, and that of J&T Express Germany's
    // depot rather than its code. The destination's code alone is none: the destination courier's waybill, made in
    // China, gives it as its address. SwiftX's "Delivery Location" names none either.
    const shown = J_AND_T_GERMANY_DEPOT.test(location) ? depots.get(location.toUpperCase())
      : location ? (placeless || SWIFTX_DOOR.test(location) ? '' : location) : statedTown(scan, country);
    const event: CarrierEvent = {
      // A clock at midnight to the second is a day the tracker had no hour for.
      ...(time ? { time } : { local_time: local.endsWith('T00:00:00') ? local.slice(0, 10) : local }),
      ...(shown ? { location: shown } : {}),
      description: english ? `${english}${phones.length ? ` (${phones.join(', ')})` : ''}` : whole,
      // The English leaves out the office China Post's scan names, and the words around a phone.
      ...(english && (whole !== description || /【[^】]+】/.test(whole)) ? { original_description: whole } : {}),
      ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    const receiver = staged?.stage === 'delivered' && whole !== description ? jsExpressReceiver(whole) : '';
    if (receiver) receivers.set(event, receiver);
    return event;
  });

  // JS Express lists its rows by wall clock, so its own step on China's clock heads the later scans of a courier in
  // America. Rows all dated to an instant are put in its order when the newest is over an hour later than the first:
  // a partner's record a minute after the warehouse's scan stays where the reply has it.
  const instants = events.map((event) => Date.parse(event.time ?? ''));
  if (Math.max(...instants) - instants[0]! > 3_600_000) events.sort((left, right) => Date.parse(right.time!) - Date.parse(left.time!));

  // A pickup read as an acceptance after the parcel has moved, as the driver's from the parcelshop it waited in, is a
  // hand-over on the way: in transit.
  readLateAcceptances({ status: 'unknown', events }).events?.forEach((event, index) => {
    if (event.stage !== events[index]!.stage) events[index]!.stage = event.stage;
  });
  // iMile's parcel back at its station ("【…】 Back To DS.", under DDF) after a run that never reached it ("Route not
  // completed", in transit) is no attempt either; after the driver's failed attempt it is that attempt told again.
  readImileStationReturns(events);
  // So is J&T Express Germany's parcel at its delivering depot: back from the round, the missed round.
  readJsExpressDepotReturns(events);
  // The clearance agent's receipt once customs has released the parcel, in 4PX's words, holds it no longer.
  readAgentAfterRelease(events);

  // Oldest first: the depot's receipt keeps the stage of the scan before it with no source of its own. Before a round
  // the parcel is in transit; after a missed delivery it is back from that round, waiting for the next one or for the
  // recipient's request. USPS's reminder to book a redelivery is a notice that keeps it too. So is, while the order
  // alone registers the parcel, a row the map records as moving nothing: read by its words alone, a partner's
  // "Processed", its record of the parcel's data filed before JS Express's collection, came as a move before it.
  // The tracker lists rows by wall clock, so such a row on another clock can sit under the collection it follows:
  // "Shipment not yet received or processed" at 18:24 +01:00, a minute after the sorting centre's scan at 01:23
  // +08:00 the next day. Dated to an instant, it keeps the stage the parcel had by then.
  const staged = events.flatMap((event) => {
    const [wording, at] = [event.description ?? '', Date.parse(event.time ?? '')];
    return event.stage && event.stage !== 'pending' && Number.isFinite(at) && !isJsExpressDepotReceipt(wording) && !isUspsRedeliveryReminder(wording)
      ? [{ at, stage: event.stage as Stage }] : [];
  });
  const stageBy = (at: number): Stage | undefined => !Number.isFinite(at) ? undefined
    : staged.reduce<{ at: number; stage: Stage } | undefined>((last, scan) => scan.at <= at && (!last || scan.at > last.at) ? scan : last, undefined)?.stage;
  let previous: Stage | undefined;
  for (const event of [...events].reverse()) {
    const wording = event.description ?? '';
    const filed = previous === 'registered' && !event.stage && isJsExpressGap(wording);
    const notice = isJsExpressDepotReceipt(wording) || isUspsRedeliveryReminder(wording) || filed;
    if (previous && notice) {
      Object.assign(event, { stage: (filed ? stageBy(Date.parse(event.time ?? '')) : undefined) ?? previous, stage_source: 'none' });
      continue;
    }
    // A note mapped as pending, such as the call to the recipient, keeps the stage before it too.
    if (event.stage !== 'pending') previous = (event.stage as Stage | undefined) ?? previous;
  }

  // Once a row sends the parcel back to its sender, as Colissimo's "Il va être retourné à l'expéditeur", USPS's "Return
  // to Sender Processed", JS Express's "Return to Sender" or a German partner's "UNDELIVERABLE: BACK TO SENDER (CONSIGNEE
  // REFUSED SHIPMENT)", the rows after it are the way back: a move, a round or a wait for collection is the return under
  // way, an exception, and a delivery is the parcel back with the sender. JS Express's own note alone does not settle it:
  // the courier can still try again, on a round from a place an earlier one left from.
  let returning = false;
  let noted = false;
  const rounds = new Set<string>();
  for (const event of [...events].reverse()) {
    const wording = normalizeStatusWording(event.description ?? '');
    const place = event.stage === 'out_for_delivery' ? clean(event.location).toLowerCase() : '';
    if (noted && place && rounds.has(place)) returning = noted = false;
    if (place && !returning) rounds.add(place);
    if (returning) {
      event.provider_leg = 'return';
      if (event.stage === 'delivered') Object.assign(event, { stage: 'returned', stage_source: 'carrier_map' });
      else if (RETURN_LEG_STAGES.has(event.stage ?? '')) Object.assign(event, { stage: 'exception', stage_source: 'carrier_map' });
    }
    // The return code, which the parcel back at its sender's shares.
    if (event.provider_code === 'DRS' && event.stage === 'exception') event.return_state = 'under_way';
    if (SENDS_BACK.test(wording)) {
      noted = RETURN_NOTE.test(wording) && (noted || !returning);
      returning = true;
    }
  }

  // Where a row has no instant, the reply's order stands: a history mixes the clocks of several countries.
  // The newest row's instant, when it has one, is the last update, and a dated
  // delivery's is the delivery time.
  const newest = events[0]!;
  const moved = (event: CarrierEvent) => event.stage && event.stage_source !== 'none';
  const current = events.find((event) => moved(event) && event.stage !== 'pending') ?? events.find(moved);
  const stage = current?.stage as Stage | undefined;
  const leftAt = stage === 'delivered' ? hualeiLeftAt(current!.description) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time! }),
    ...(stage === 'delivered' && current!.time ? { delivered_at: current!.time } : {}),
    ...(stage === 'delivered' && receivers.get(current!) ? { signed_by: receivers.get(current!) } : {}),
    ...(leftAt ? { delivery_note: leftAt } : {}),
    expected_delivery: stage === 'delivered' || stage === 'returned' ? null
      : (stage === 'out_for_delivery' ? roundDay(current!) : null) ?? estimateDay(waybill),
    ...(country ? { destination_country: country } : destination ? { destination_country_name: destination } : {}),
    ...partner,
    ...(own !== normalizeTrackingNumber(rawNumber) ? { canonical_tracking_number: own } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
