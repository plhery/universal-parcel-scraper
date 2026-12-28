import { DateTime } from 'luxon';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { canadaProvinceTimeZone, firstOccurrence, usStateTimeZone } from '../../core/time/index.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';
import { mainZone } from '../../places/zones.js';
import { dateDhlRows } from '../gzyl/dhl-rows.js';
import { dateHualeiGofoRows, dateWallClocks, hualeiGofoStationClock, isHualeiUsPartnerRow } from '../gzyl/gofo-rows.js';
import { dateJtMexicoRows } from '../gzyl/jt-mexico-rows.js';
import { dateHualeiDpdRows, hualeiGofoFranceClock, isHualeiDpdScan } from '../gzyl/europe-rows.js';
import { hualeiUspsMisreadClock, withoutHualeiUspsCopies } from '../gzyl/usps-rows.js';
import {
  hualeiDpdRow, normalizeHualeiNumber, parseHualeiPage, parseHualeiTrack, type HualeiOffsetClock, type HualeiRow, type HualeiTenant, type HualeiZoneClock,
} from '../gzyl/hualei.js';
import { namesUsps } from '../gzyl/text.js';
import {
  isJrtCanadaPostTown, isJrtDhlCountryCode, isJrtDhlGermanRow, isJrtDhlLabel, isJrtDhlRow, isJrtFlightNotice, isJrtJtMexicoRow, isJrtRoyalMailAdvice,
  isJrtUpsRow, jrtCanadaPostPlace, jrtEnglish, jrtLineCanadaTown, jrtStage, repeatsJrtRow,
} from './status.js';

export const PROVIDER = 'JRT';

// On the line into Canada the tracker copies the courier's rows, and the customs release before them,
// under the town and its province's code ("Example Town ON"), on the wall clock there: read on Beijing
// time, UniUni's receipt came 13 hours before UniUni's own row at the same minute and second.
const CANADA_TOWN = /^[^,]*\p{L}[^,]*?[ ,]\s*(AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT)$/u;
/** The zone of a place the tracker writes as a Canadian town and its province's code; null for another place. */
export const jrtCanadaZone = (place: string): string | null => canadaProvinceTimeZone(CANADA_TOWN.exec(place.trim())?.[1]);

// On the line that ends with Canada Post, the line's own rows at a Canadian town ("CA TORONTO") are on that town's wall
// clock, and the tracker's copies of Canada Post's ("TORONTO, CA") on the platform's: read so, both give the same second
// for a scan the record holds twice.
const CANADA_POST = /\bcanada post\b/i;
const isCanadaPostRecord = (rows: readonly HualeiRow[], destination: string): boolean => (destination === '' || destination === 'CA')
  && rows.some(({ content, location }) => CANADA_POST.test(content) || jrtLineCanadaTown(location) !== null);

/** The clock of a row at a Canadian town on a line that ends with Canada Post; null for another row. */
function canadaPostClock({ location }: HualeiRow, rows: readonly HualeiRow[], destination: string): 'platform' | HualeiZoneClock | null {
  const town = jrtLineCanadaTown(location);
  if ((!town && !isJrtCanadaPostTown(location)) || !isCanadaPostRecord(rows, destination)) return null;
  if (!town) return 'platform';
  const place = locatePlace(town, { countries: ['CA'] });
  // A town whose accented letter the tracker lost ("MONTR AL") is read on the country's main clock.
  const zone = (place?.precision === 'city' && place.country === 'CA' ? placeTimeZone(place) : null) ?? mainZone('CA');
  return zone ? { zone, basis: 'carrier' } : null;
}

export const JRT_ORIGIN = 'http://106.53.64.22:8082';

// FedEx's scan at a town and its country's code, as FedEx's own tracker writes it ("EXAMPLE TOWN US"), on FedEx's wall
// clock: read on Beijing time, a plane reached Anchorage before it left Guangzhou. With a province and commas
// ("EXAMPLE TOWN, GL, NL") the same scan is on Beijing time, seven hours after FedEx's own clock in winter.
const FEDEX_PLACE = /^[A-Z][A-Z .'-]* [A-Z]{2}$/;
const FEDEX = /\bfedex\b/i;
const isFedexScan = ({ location }: HualeiRow, rows: readonly HualeiRow[]): boolean =>
  FEDEX_PLACE.test(location.trim()) && rows.some(({ content }) => FEDEX.test(content));

const BRITISH_CLOCK: HualeiZoneClock = { zone: 'Europe/London', basis: 'carrier' };
/** A row's clock: the platform's, or that of the delivering carrier the tracker copies the row from. */
function jrtClock(row: HualeiRow, rows: readonly HualeiRow[], destination: string): 'platform' | 'wall' | HualeiZoneClock | HualeiOffsetClock {
  const { content, location } = row;
  if (isJrtDhlLabel(content, location)) return { offset: '+00:00' };
  if (isJrtRoyalMailAdvice(content, location)) return BRITISH_CLOCK;
  const canadaPost = canadaPostClock(row, rows, destination);
  if (canadaPost) return canadaPost;
  const misread = hualeiUspsMisreadClock(row, rows);
  if (misread) return misread;
  // USPS's scan at a town and its state's code is on the platform's clock, as its others are; GOFO's keeps the town's.
  const wall = isJrtUpsRow(content, location) || (isHualeiUsPartnerRow(content, location) && !namesUsps(content)) || isJrtDhlRow(content, location)
    || isJrtJtMexicoRow(content) || jrtCanadaZone(location) !== null || isHualeiDpdScan(row, rows) || isFedexScan(row, rows);
  return hualeiGofoFranceClock(row) ?? (wall ? 'wall' : hualeiGofoStationClock(row, rows) ?? 'platform');
}

// Once JRT hands a parcel over, the record's tracking number is the delivering carrier's, as
// DHL's into Europe, CTT Express's into Spain or FedEx's on the line to Ireland, whose product
// names FedEx, or DPD Switzerland's on the line into Switzerland, whose rows name DPD, or DPD France's on the line
// into France, whose product names DPD, and JRT's own number, which still finds the order, is in no field.
export const JRT: HualeiTenant = {
  carrier: 'jrt', provider: PROVIDER, origin: JRT_ORIGIN, stage: jrtStage, english: jrtEnglish, clock: jrtClock, returnArrives: true,
  ownNumber: /^JRT\d{10}[A-Z]{2}$/, unlabelledPartners: ['dhl', 'ctt-express'], productPartners: [[/\bFEDEX\b/i, 'fedex'], [/\bDPD\b/i, 'dpd-fr']],
  rowBrand: hualeiDpdRow, repeats: repeatsJrtRow,
  notice: (_code, wording) => isJrtFlightNotice(wording),
  // 转运中 and 出货 (shipped out): JRT can drop its receipt and departure once the parcel has left, keeping the platform's
  // row and the flight booked, or the row and its note that the shipment's data went to FedEx.
  moving: ['TS', 'CO'],
};

/**
 * The result with the rows the tracker copies from DHL dated, each keeping its wall clock, and without a country's code
 * for a place: the code is the destination's even on DHL's rows in Germany.
 */
export function dateJrtDhlRows(result: CarrierResult): CarrierResult {
  const dated = dateDhlRows(result, { isRow: isJrtDhlRow, isGermanRow: isJrtDhlGermanRow });
  const coded = (event: CarrierEvent) => isJrtDhlCountryCode(event.description ?? '', event.location ?? '');
  if (!dated.events?.some(coded)) return dated;
  return { ...dated, events: dated.events.map((event) => {
    if (!coded(event)) return event;
    const placeless = { ...event };
    delete placeless.location;
    return placeless;
  }) };
}

// J&T Express Mexico's site before the colony, the town and the colony again, run together: "SITE.cedisNorteVilla DosNorte".
// The map read the colony as a town of another state.
const JT_MEXICO_RUN_TOGETHER = /^\S+?\.(?:pdv|cedis|sc)(?=\p{L})/iu;
const JT_MEXICO_TOWN = /^【([^【】\d]{2,80})】/u;

/**
 * The result with the rows the tracker copies from J&T Express Mexico dated on J&T's clock, a place run together
 * replaced by the town the row's words open with.
 */
export function dateJrtJtMexicoRows(result: CarrierResult): CarrierResult {
  const dated = dateJtMexicoRows(result);
  const town = (event: CarrierEvent) => (JT_MEXICO_RUN_TOGETHER.test(event.location ?? '') && isJrtJtMexicoRow(event.description ?? '')
    ? JT_MEXICO_TOWN.exec(event.description!)?.[1] : undefined);
  return dated.events?.some(town) ? { ...dated, events: dated.events.map((event) => {
    const location = town(event);
    return location ? { ...event, location } : event;
  }) } : dated;
}

/** The result with the rows at a Canadian town dated on its province's clock. */
export const dateJrtCanadaRows = (result: CarrierResult): CarrierResult => dateWallClocks(result, (event) => {
  const zone = jrtCanadaZone(event.location ?? '');
  return zone ? { zone, basis: 'place' } : null;
});

/** The result with each scan at a Canadian town that the line and Canada Post both give kept once, as Canada Post's. */
export function dropJrtCanadaCopies(result: CarrierResult): CarrierResult {
  const words = (event: CarrierEvent) => normalizeStatusWording(event.description ?? '');
  const copied = (event: CarrierEvent) => jrtLineCanadaTown(event.location ?? '') !== null && result.events?.some((other) =>
    isJrtCanadaPostTown(other.location ?? '') && other.location === jrtCanadaPostPlace(event.location!.trim())
    && words(other) === words(event) && instant(other) === instant(event));
  return result.events?.some(copied) ? { ...result, events: result.events.filter((event) => !copied(event)) } : result;
}

// USPS's sentence names its own clock, day and the facility's state ("… at 3:14 am on November 9, 2026 in EXAMPLE, IL.").
// The tracker dates it an hour early, on Eastern time, beside the partner's own row at that minute on Chicago's.
const USPS_SENTENCE_CLOCK = / -> your item\b.{0,120}? at (\d{1,2}:\d{2} [ap]m) on ([A-Z][a-z]{2,8} \d{1,2}, \d{4}) in [^.]{1,80}?,\s*([A-Z]{2})\s*\./i;
const instant = (event: CarrierEvent | undefined): number => (event?.time ? Date.parse(event.time) : Number.NaN);

/**
 * The result with each USPS sentence dated at the clock it names, in its facility's state, newest first among the
 * dated rows. A row `dates` refuses keeps its clock.
 */
export function dateJrtUspsSentences(result: CarrierResult, dates: (event: CarrierEvent) => boolean = () => true): CarrierResult {
  const named = (event: CarrierEvent) => {
    const parts = dates(event) ? USPS_SENTENCE_CLOCK.exec(event.description ?? '') : null;
    const zone = parts ? usStateTimeZone(parts[3]) : null;
    const wall = parts && zone ? firstOccurrence(DateTime.fromFormat(`${parts[2]} ${parts[1]}`, 'MMMM d, yyyy h:mm a', { zone, locale: 'en-US' })) : null;
    const time = wall?.isValid ? wall.toISO({ suppressMilliseconds: true }) : null;
    return time && zone ? { time, zone } : null;
  };
  if (!result.events?.some(named)) return result;
  const events = [...result.events];
  events.forEach((event, index) => {
    const clock = named(event);
    if (!clock) return;
    const dated: CarrierEvent = { ...event, time: clock.time, time_zone: clock.zone, time_zone_basis: 'place' };
    delete dated.local_time;
    let at = index;
    events[at] = dated;
    while (at > 0 && instant(events[at - 1]) < instant(events[at])) {
      [events[at - 1], events[at]] = [events[at]!, events[at - 1]!];
      at -= 1;
    }
  });
  return { ...result, last_update: events[0]?.time ?? result.last_update, events };
}

// USPS's scans can reach the tracker three times: under the place with the country's code after it ("EXAMPLE
// TOWN, ST 00000 US"), seconds after the scan; under the place alone, at the scan's second; and under the place
// alone an hour early, in the status alone or with USPS's sentence after the arrow. Each scan is kept once, on its
// clock: the copy under the place alone when one comes at that clock, else the one with the code. Where every copy
// under the place alone came an hour early, as at the delivering post office, a row there with no other copy, such
// as the delivery, is moved on the hour too.
const COUNTRY_CODE_TAIL = /(?:(?<=\d),)? [A-Z]{2}$/;
const HOUR = 3_600_000;
const SKEW = 60_000;

/** The result with each USPS scan the tracker copies kept once, on its clock. */
export function dateJrtUspsCopies(result: CarrierResult): CarrierResult {
  const events = result.events ?? [];
  const places = new Set(events.map((event) => event.location ?? ''));
  const coded = (event: CarrierEvent) => COUNTRY_CODE_TAIL.test(event.location ?? '') && places.has(event.location!.replace(COUNTRY_CODE_TAIL, ''));
  if (!events.some(coded)) return result;
  const placeOf = (event: CarrierEvent) => (coded(event) ? event.location!.replace(COUNTRY_CODE_TAIL, '') : event.location ?? '');
  const statusOf = (event: CarrierEvent) => normalizeStatusWording((event.description ?? '').split(' -> ')[0]!);
  const copiedPlaces = new Set(events.filter(coded).map(placeOf));
  const copies = (event: CarrierEvent, lead: number) => (copiedPlaces.has(placeOf(event)) ? events.filter((other) => other !== event
    && placeOf(other) === placeOf(event) && statusOf(other) === statusOf(event) && Math.abs(instant(other) - instant(event) - lead) < SKEW) : []);
  const early = (event: CarrierEvent) => copies(event, HOUR).length > 0;
  const dropped = new Set(events.filter((event) => early(event) || (coded(event) && copies(event, 0).some((other) => !coded(other)))));
  const latePlaces = new Set([...copiedPlaces].filter((place) => {
    const alone = events.filter((event) => !coded(event) && event.location === place);
    return alone.some(early) && !alone.some((event) => copies(event, 0).some(coded));
  }));
  const moved = new Set<CarrierEvent>();
  const kept = events.filter((event) => !dropped.has(event)).map((event) => {
    if (coded(event) || !latePlaces.has(event.location ?? '') || copies(event, 0).length || !event.time) return event;
    const time = DateTime.fromISO(event.time, { setZone: true }).plus({ hours: 1 }).toISO({ suppressMilliseconds: true });
    if (!time) return event;
    const next = { ...event, time };
    moved.add(next);
    return next;
  });
  if (!dropped.size && !moved.size) return result;
  for (let index = 0; index < kept.length; index++) {
    if (!moved.has(kept[index]!)) continue;
    for (let at = index; at > 0 && instant(kept[at - 1]) < instant(kept[at]); at--) [kept[at - 1], kept[at]] = [kept[at]!, kept[at - 1]!];
  }
  return { ...result, last_update: kept[0]?.time ?? result.last_update, events: kept };
}

/**
 * The result with the rows the tracker copies from DHL, DPD, J&T Express Mexico, the courier into Canada, GOFO and USPS
 * dated on their clocks. A USPS row moved on the hour with the copies at its place keeps that clock.
 */
export function dateJrtRows(result: CarrierResult): CarrierResult {
  const dated = dateHualeiGofoRows(dropJrtCanadaCopies(dateJrtCanadaRows(dateJrtJtMexicoRows(dateHualeiDpdRows(dateJrtDhlRows(result))))));
  const unmoved = new Set(dated.events);
  return withoutHualeiUspsCopies(dateJrtUspsSentences(dateJrtUspsCopies(dated), (event) => unmoved.has(event)));
}

export const normalizeJrtNumber = (raw: string): string => normalizeHualeiNumber(raw, PROVIDER);
/** The track interface's reply, or null when it holds no row for the number. */
export function parseJrtTrack(payload: unknown, number: string, readAt?: number): CarrierResult | null {
  const result = parseHualeiTrack(payload, number, JRT, readAt);
  return result && dateJrtRows(result);
}
export const parseJrtPage = (html: string, number: string, readAt?: number): CarrierResult =>
  dateJrtRows(parseHualeiPage(html, number, JRT, readAt));
