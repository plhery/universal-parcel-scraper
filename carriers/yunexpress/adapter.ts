import { DateTime, FixedOffsetZone } from 'luxon';
import type { Request as BrowserRequest, Response as BrowserResponse } from 'playwright-core';
import { recognizeFromBrowserLookup, type AdapterEnvironment, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { carrierIdsFromPartnerLinks, carrierIdsFromPartnerSite } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { isDayAhead, isEmptyDate, windowEstimate } from '../../core/result/window.js';
import { runSteps } from '../../core/runner/index.js';
import { PageRest } from '../../core/runner/pageRest.js';
import { languageStageStatus, type ClassifiedStatus } from '../../core/status/index.js';
import { readReturnLeg, returnLegStage } from '../../core/status/returnLeg.js';
import type { ReturnTripScan } from '../../core/status/statusMap.js';
import { countryCode, explicitOffsetTime, EXPLICIT_OFFSET_PATTERN, firstOccurrence } from '../../core/time/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { clean, type TrawlClient, type TrawlScrapeResponse } from '../../core/transport/index.js';
import { withLocalBrowser } from '../../core/transport/localBrowser.js';
import { isRecord } from '../../core/types.js';
import { airportTimeZone, locatePlace, placeTimeZone } from '../../places/index.js';
import { hasSeveralClocks, keepsZone, mainZone } from '../../places/zones.js';
import { chinaPostAirline, chinaPostDestinationScan } from '../china-post/status.js';
import { readDhlRoundLoading } from '../dhl/loading.js';
import { emileStage } from '../emile/status.js';
import { endsGofoReturn, startsGofoReturn } from '../gofo/status.js';
import { hualeiLeftAt } from '../gzyl/usps-rows.js';
import { readImileStationReturns } from '../imile/status.js';
import { jAndTAuRelayedStage, relaysJAndTAu } from '../j-and-t-au/status.js';
import { YUNEXPRESS_IMPORT_CUSTOMS, YUNEXPRESS_ORIGIN_ZONE as ORIGIN_ZONE, isCttExpressRow, isEvriRow, namesCttExpress, namesEvri, yunExpressNoticeZone, yunExpressOriginLeg } from './clock.js';
import { chinaPostOffice, chinaPostRelayEnglish, isPartnerState, isYunExpressDataRecord, isYunExpressDhlPreAdvice, isYunExpressNotice, isYunExpressWarehousePickup, keepBrokerAfterClearance, withoutMarkup, withoutParcelNumber, withoutRepeatedParts, yunExpressCodeStatus, yunExpressStatus } from './status.js';

const API = 'https://services.yuntrack.com/Track/Query';
const MAX_BYTES = 1_000_000;

// YunExpress's waybills: YT and sixteen digits, or JM and sixteen digits for some routes, which its tracker binds alike.
// A YT waybill may go on with U and three digits, a waybill of its own that the tracker binds by the whole number.
export const YUNEXPRESS_NUMBER = /^(?:YT\d{16}(?:U\d{3})?|JM\d{16})$/;
// Aramex New Zealand's MX labels, by which the tracker also answers for the parcels YunExpress hands to Aramex there.
const ARAMEX_NZ_LABEL = /^MX\d{10}$/;
// ETdropship's labels: ET and the sixteen digits of the YT waybill it relabels, which its own tracker asks for as YT.
const ETDROPSHIP_LABEL = /^ET(\d{16})$/;
// Shippers' own order numbers, by which the tracker answers beside the waybill it gave the parcel: PN and eleven digits,
// or SO, the order's day and six digits.
const SHIPPER_ORDER = /^(?:PN\d{11}|SO20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{6})$/;

export function normalizeYunExpressNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/[\s.-]/g, '').replace(ETDROPSHIP_LABEL, 'YT$1');
  if (!YUNEXPRESS_NUMBER.test(number) && !ARAMEX_NZ_LABEL.test(number) && !SHIPPER_ORDER.test(number)) {
    throw new InvalidInputError('YunExpress', 'YunExpress requires a YT or JM parcel reference, a PN or SO order number, or the Aramex New Zealand label it hands a parcel over with');
  }
  return number;
}

export function yunExpressTrackingUrl(raw: string): string {
  return `https://www.yuntrack.com/parcelTracking?id=${normalizeYunExpressNumber(raw)}`;
}

function eventClock(raw: string, offset?: string): Pick<CarrierEvent, 'time'> & { local_time?: string } {
  if (EXPLICIT_OFFSET_PATTERN.test(raw)) {
    const parsed = explicitOffsetTime(raw);
    if (!parsed) throw new SchemaError('YunExpress', 'YunExpress returned an invalid scan time');
    return { time: parsed.iso };
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) throw new SchemaError('YunExpress', 'YunExpress returned an invalid scan time');
  const parsed = DateTime.fromISO(`${raw}${offset ?? ''}`, { setZone: true, zone: 'UTC' });
  if (!parsed.isValid) throw new SchemaError('YunExpress', 'YunExpress returned an invalid scan time');
  const iso = parsed.toISO({ suppressMilliseconds: true, includeOffset: Boolean(offset) });
  return offset ? { time: iso } : { local_time: iso };
}

const wording = (event: CarrierEvent) => (event.description ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
/** The offset the latest-scan record states for China Post's scans. */
const CHINA_OFFSET = '+08:00';
const ARRIVAL = 'international flight has arrived';
// A hand-over to the last-mile carrier, which relays what follows.
const HANDOVER = /^shipment (?:is )?in transit to (?:carrier|dhl)$/;
// GOFO names its own facilities on its scans after the flight in.
const GOFO_FACILITY = /^arrived at gofo\b/;
/**
 * La Poste's scans at its sorting platforms, as the feed relays them in
 * France: their wall clocks are UTC, whatever offset the latest-scan record
 * states. Its arrival in France at 13:21:33 is La Poste's 14:21:33+01:00, and
 * 16:08:37 in summer its 18:08:37+02:00; a departure to the delivery centre
 * follows the platform's scan only on UTC. Its delivery office's scans keep
 * the office's clock.
 */
const LA_POSTE_UTC = new Set(['arrived at destination', 'handled by local carrier', 'transport to delivery centre']);

/**
 * Some platforms' one scan comes twice: "Handled by local carrier" at La Poste's second, and "Arrived at destination" with
 * Paris's offset taken off once more, an hour before it in winter and two in summer. The early copy goes.
 */
function dropLaPosteCopies(events: CarrierEvent[]): void {
  const copyOf = (event: CarrierEvent, scan: CarrierEvent) => wording(scan) === 'handled by local carrier' && scan.location === event.location
    && Date.parse(scan.time!) - Date.parse(event.time!) === DateTime.fromISO(scan.time!).setZone('Europe/Paris').offset * 60_000;
  const copies = events.filter((event, at) => wording(event) === 'arrived at destination' && event.location
    && events.slice(0, at).some((scan) => copyOf(event, scan)));
  for (const copy of copies) events.splice(events.indexOf(copy), 1);
}

/**
 * YunExpress's notice that DHL has the parcel's data names the destination country while the
 * parcel is still in China: that country is no place the parcel has been, but its clock is the
 * notice's: the latest-scan record states the country's offset for it. A country of several
 * clocks keeps the place, which the facade reads.
 */
function destinationPreAdvice(description: string, location: string, country: string) {
  const zone = isYunExpressDhlPreAdvice(description) && location === country && !hasSeveralClocks(country) ? mainZone(country) : null;
  if (!zone) return undefined;
  return (clock: { time?: string; local_time?: string }): CarrierEvent => {
    if (clock.time || !clock.local_time) return { ...clock, location: '' };
    const time = firstOccurrence(DateTime.fromISO(clock.local_time, { zone })).toISO({ suppressMilliseconds: true })!;
    return { ...clock, time, time_zone: zone, time_zone_basis: 'destination', location: '' };
  };
}

/**
 * Dates on the last-mile carrier's own clock the notices it writes before it has the parcel (`yunExpressNoticeZone`) and
 * every row CTT Express or Evri has relayed (`utcRow`), wherever it is listed and with a place too.
 */
function datePartnerNotices(events: CarrierEvent[], utcRow: (description: string) => boolean): CarrierEvent[] {
  return events.map((event) => {
    const description = event.description ?? '';
    const zone = event.time || !event.local_time ? null : utcRow(description) ? 'UTC' : event.location ? null : yunExpressNoticeZone(description);
    const time = zone && firstOccurrence(DateTime.fromISO(event.local_time!, { zone })).toISO({ suppressMilliseconds: true });
    return zone && time ? { ...event, time, time_zone: zone, time_zone_basis: 'carrier' } : event;
  });
}

/**
 * CTT Portugal's steps, which CTT Express relays on a parcel to Portugal at Lisbon's wall clock with Madrid's offset
 * (carriers/ctt-express): the parcel's arrival at its centre, the first "Delegación destino", its round and its delivery.
 * CTT Portugal's own row of the arrival is an hour after the instant given, to the second, and CTT Express's own branch
 * scans, on UTC, follow it within a minute.
 */
function dateCttPortugalSteps(events: CarrierEvent[], cttRow: (description: string) => boolean): CarrierEvent[] {
  const arrival = events.map(wording).lastIndexOf('delegación destino');
  return events.map((event, at) => {
    if (!event.time || !cttRow(event.description ?? '') || (at !== arrival && !/^(?:en reparto|entregado)$/.test(wording(event)))) return event;
    const local = DateTime.fromISO(event.time, { setZone: true }).setZone('Europe/Madrid').toISO({ includeOffset: false, suppressMilliseconds: true })!;
    const time = firstOccurrence(DateTime.fromISO(local, { zone: 'Europe/Lisbon' })).toISO({ suppressMilliseconds: true })!;
    return { ...event, time, local_time: local, time_zone: 'Europe/Lisbon', time_zone_basis: 'carrier' };
  });
}

/**
 * The line's pickup at the sender's warehouse in China, which names the destination country too. It is on China's
 * clock: read on Chile's, it came after the operation hub's scans, and Ship24 states it +08:00, two hours before them.
 */
function originPickup(description: string, location: string, country: string, origin: string) {
  if (!isYunExpressWarehousePickup(description) || location !== country || origin === country) return undefined;
  return (clock: { time?: string; local_time?: string }): CarrierEvent => clock.time || !clock.local_time ? { ...clock, location: '' }
    : { ...clock, time: eventClock(clock.local_time, '+08:00').time, time_zone: ORIGIN_ZONE, time_zone_basis: 'carrier', location: '' };
}

/**
 * Dates the rows without a place that China's leg holds, up to the flight
 * out, on China's or Hong Kong's clock when the nearest row with a place, the
 * older one first, is there (`yunExpressOriginLeg`). Events are newest first.
 */
function dateOriginLeg(events: CarrierEvent[]): CarrierEvent[] {
  const leg = yunExpressOriginLeg(events.map((event) => ({ location: event.location ?? '', wording: event.description ?? '' })));
  return events.map((event, at) => {
    const zone = leg[at];
    if (!zone || !event.local_time || event.time) return event;
    const time = firstOccurrence(DateTime.fromISO(event.local_time, { zone })).toISO({ suppressMilliseconds: true })!;
    return { ...event, time, time_zone: zone, time_zone_basis: 'neighbour' };
  });
}

/**
 * Dates the flight's arrival and the destination's import customs rows that
 * name no place, or only the destination country, on the clock of the airport
 * the record says the flight lands at. The feed gives them that airport's wall
 * clock: it lists the import clearance after the flight out, which China's
 * clock would put before it, and a customs row that names its town keeps the
 * town's clock. The clearance's start comes an hour before its completion on
 * that clock; read on China's, a US clearance started while the flight was in
 * the air came before the flight out.
 */
function dateArrivalAirport(events: CarrierEvent[], airport: unknown, country: string): CarrierEvent[] {
  const code = clean(airport, 8).toUpperCase();
  const zone = /^[A-Z]{3}$/.test(code) && /^[A-Z]{2}$/.test(country) ? airportTimeZone(code) : null;
  if (!zone || !keepsZone(country, zone)) return events;
  return events.map((event) => {
    const words = wording(event);
    if (event.time || !event.local_time || (words !== ARRIVAL && !YUNEXPRESS_IMPORT_CUSTOMS.test(words))) return event;
    if (event.location && countryCode(event.location) !== country) return event;
    const time = firstOccurrence(DateTime.fromISO(event.local_time, { zone })).toISO({ suppressMilliseconds: true });
    return time ? { ...event, time, time_zone: zone, time_zone_basis: 'destination' } : event;
  });
}

// A Japanese courier's wording without kana, 集荷, 輸送中, 配達中 or 保管中, or its office, …営業所. China Post writes 输 and 达.
const JAPANESE_COURIER = /集荷|保管中|[輸達営]/u;

/** A scan China Post relays in Chinese; a line with kana or hangul, or in Japan's own characters, is a partner's. */
function chinaPostRelay(description: string, location = ''): boolean {
  return /\p{Script=Han}/u.test(description) && !JAPANESE_COURIER.test(`${description} ${location}`)
    && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(description);
}

/**
 * Dates China Post's scans, which the feed relays in Chinese, on China's clock
 * wherever they happen: China Post dates its own scans abroad on Beijing time.
 * The destination post's own scans, which China Post copies on that post's wall
 * clock, take the destination's where it keeps one, else wait for the scans
 * around them.
 */
function dateChinaPostScans(events: CarrierEvent[], destination: string): CarrierEvent[] {
  const zone = /^[A-Z]{2}$/.test(destination) && !hasSeveralClocks(destination) ? mainZone(destination) : null;
  return events.map((event) => {
    if (event.time || !event.local_time || !chinaPostRelay(event.description ?? '', event.location)) return event;
    if (!chinaPostDestinationScan(event.description ?? '')) {
      return { ...event, time: eventClock(event.local_time, '+08:00').time, time_zone: ORIGIN_ZONE, time_zone_basis: 'carrier' };
    }
    const time = zone && firstOccurrence(DateTime.fromISO(event.local_time, { zone })).toISO({ suppressMilliseconds: true });
    return zone && time ? { ...event, time, time_zone: zone, time_zone_basis: 'destination' } : event;
  });
}

/**
 * Dates the destination leg's rows on the offset the latest-scan record
 * states, when no row of that leg names a place: one partner relays the leg,
 * and with no place the facade would read it on China's clock. The leg is
 * what follows the flight in, else the hand-over to the last-mile carrier,
 * else it starts at GOFO's first facility; a parcel sent within its
 * destination country is one leg. Events are newest first, and the newest is
 * the stated scan. When that is CTT Express's or Evri's, on UTC, YunExpress's
 * rows before it are on the destination's clock instead (`home`).
 */
function dateDestinationLeg(events: CarrierEvent[], offset: string | undefined, domestic: boolean, home: string | null): CarrierEvent[] {
  const zone = home ?? (offset ? FixedOffsetZone.parseSpecifier(`UTC${offset}`) : null);
  if (!offset || !zone) return events;
  const arrival = events.map(wording).indexOf(ARRIVAL);
  const handover = events.findIndex((event) => HANDOVER.test(wording(event)));
  const facility = events.map((event) => GOFO_FACILITY.test(wording(event))).lastIndexOf(true);
  const end = arrival >= 0 ? arrival : domestic ? events.length : handover >= 0 ? handover : facility + 1;
  if (events.slice(0, end).some((event) => event.location)) return events;
  return events.map((event, at) => at >= end || event.time || !event.local_time ? event
    : typeof zone === 'string' ? { ...event, time: firstOccurrence(DateTime.fromISO(event.local_time, { zone })).toISO({ suppressMilliseconds: true })!, time_zone: zone, time_zone_basis: 'destination' }
      : { ...event, time: eventClock(event.local_time, offset).time, time_zone: zone.name, time_zone_basis: 'neighbour' });
}

/** Toronto's clock, on which Emile dates every scan it makes, in Vancouver or Calgary too. */
const EMILE_ZONE = 'America/Toronto';

/**
 * Emile's scans of a parcel handed to it in Canada, relayed after the flight
 * in, on Emile's clock: Emile states Toronto's offset for each of them, and so
 * does the latest-scan record for the newest. The feed names their towns, and
 * on a western town's clock they would sit hours late.
 */
function dateEmileScans(events: CarrierEvent[], emile: boolean): CarrierEvent[] {
  const arrival = emile ? events.map(wording).indexOf(ARRIVAL) : -1;
  if (arrival < 0) return events;
  return events.map((event, at) => {
    if (at >= arrival || event.time || !event.local_time || !emileStage(event.description ?? '')) return event;
    const time = firstOccurrence(DateTime.fromISO(event.local_time, { zone: EMILE_ZONE })).toISO({ suppressMilliseconds: true });
    return time ? { ...event, time, time_zone: EMILE_ZONE, time_zone_basis: 'carrier' } : event;
  });
}

/**
 * J&T Express Australia's scans of a parcel bound for Australia, which the
 * feed relays with a depot's code as place, keep their wall clocks for the
 * facade to date by the depot or the scans around it. The latest-scan record
 * labels one with Sydney's summer offset at a Brisbane depot, and J&T's own
 * instants are those wall clocks on Brisbane's clock, an hour later, as for the
 * scans before it, so the record's offset is left out. A history whose scans
 * read only as other carriers' do too ("Your parcel has been delivered.") is
 * not J&T's.
 */
function unlabelJAndTAuScans(events: CarrierEvent[], country: string): CarrierEvent[] {
  if (country !== 'AU' || !relaysJAndTAu(events.map((event) => event.description ?? ''))) return events;
  return events.map((event) => {
    if (!event.time || event.local_time || event.time_zone || !jAndTAuRelayedStage(event.description ?? '')) return event;
    const local = DateTime.fromISO(event.time, { setZone: true }).toISO({ includeOffset: false, suppressMilliseconds: true });
    if (!local) return event;
    const unlabelled: CarrierEvent = { ...event, local_time: local };
    delete unlabelled.time;
    return unlabelled;
  });
}

/**
 * The newest scan in a country of several clocks, on its place's clock when the
 * latest-scan record states another zone's offset that puts it before the scan
 * it follows: GMT-05:00 for a delivery the US last mile scanned in Illinois in
 * winter came an hour before its out-for-delivery there. Without that
 * contradiction, the stated offset stands.
 */
function datePlacedLatest(events: CarrierEvent[], country: string): CarrierEvent[] {
  const [latest, ...older] = events;
  if (!latest?.time || latest.local_time || latest.time_zone || !latest.location || !hasSeveralClocks(country)) return events;
  const zoneOf = (location: string | undefined) => {
    const place = location ? locatePlace(location, { countries: [country] }) : null;
    return place?.country === country && (place.precision === 'city' || place.region) ? placeTimeZone(place) : null;
  };
  const stated = DateTime.fromISO(latest.time, { setZone: true });
  const local = stated.toISO({ includeOffset: false, suppressMilliseconds: true });
  const zone = zoneOf(latest.location);
  if (!local || !zone) return events;
  const placed = firstOccurrence(DateTime.fromISO(local, { zone }));
  if (!stated.isValid || !placed.isValid || placed.offset === stated.offset) return events;
  // The nearest earlier scan with an instant, its own or its place's.
  let before: number | undefined;
  for (const event of older) {
    const other = event.time ? null : event.local_time ? zoneOf(event.location) : null;
    const at = event.time ? DateTime.fromISO(event.time) : other ? firstOccurrence(DateTime.fromISO(event.local_time!, { zone: other })) : null;
    if (at?.isValid) { before = at.toMillis(); break; }
  }
  if (before === undefined || stated.toMillis() >= before || placed.toMillis() < before) return events;
  const time = placed.toISO({ suppressMilliseconds: true });
  return time ? [{ ...latest, time, local_time: local, time_zone: zone, time_zone_basis: 'place' }, ...older] : events;
}

/**
 * China Post's arrivals and departures, relayed after the hand-over to it, name
 * their office in the wording; the office becomes the scan's place, in place
 * of the city the feed gives. An airline the feed gives as a place (邮政航空)
 * is none, as in China Post's own adapter. China Post's scans show the English
 * its adapter gives them; their stage was read from the Chinese. Clocks are
 * dated first, on the feed's places.
 */
function officesAsPlaces(events: CarrierEvent[]): CarrierEvent[] {
  return events.map((event) => {
    const scan = chinaPostOffice(event.description ?? '');
    const english = chinaPostRelayEnglish(event.description ?? '');
    const placed = scan ? { ...event, description: scan.wording, location: scan.office }
      : chinaPostAirline(event.location ?? '') ? { ...event, location: '' } : event;
    return english ? { ...placed, description: english } : placed;
  });
}

/** The one reference the relayed rows' contact links carry, as a partner's markup gives it. */
function contactReference(contents: string[]): string | undefined {
  const found = new Set(contents.flatMap((content) => [...content.matchAll(/[?&]tracNum=([A-Z0-9]{4,40})(?![A-Z0-9])/gi)]
    .map((match) => match[1]!.toUpperCase())));
  return found.size === 1 ? [...found][0] : undefined;
}

const NOTE_LINK = /<a\s[^>]{0,200}?href="([^"]{1,300})"/gi;

/**
 * The last-mile carrier whose official site the notes link to. The catalog
 * knows the host, and that carrier's own detection must offer the declared
 * reference: a brand's host can serve regional networks outside its scope. A
 * link can also be the carrier's home page, without its scheme and with a space
 * after it ("www.israelpost.co.il&nbsp;"): of the carriers on that host, the
 * one that offers the reference.
 */
function linkedPartner(notes: unknown, reference: string): string | undefined {
  if (typeof notes !== 'string' || notes.length > MAX_BYTES) return undefined;
  const offering = detectCarrierMatch(reference).candidates as string[];
  const linked = carrierIdsFromPartnerLinks([notes], 'yunexpress');
  const sites = linked.length ? [] : [...notes.matchAll(NOTE_LINK)].flatMap(([, site]) => carrierIdsFromPartnerSite(site!.replace(/&nbsp;/g, ' ')));
  const [partner, ...others] = linked.length ? linked : new Set(sites.filter((id) => id !== 'yunexpress' && offering.includes(id)));
  return partner && !others.length && offering.includes(partner) ? partner : undefined;
}

/**
 * The carrier a contact link's reference belongs to: the one the notes link
 * to, else the one whose detection alone claims the whole reference and that
 * delivers in the destination country.
 */
function contactPartner(notes: unknown, reference: string, country: string): string | undefined {
  const linked = linkedPartner(notes, reference);
  if (linked) return linked;
  const detected = detectCarrierMatch(reference);
  return detected.confidence === 'high' && detected.carrier !== 'yunexpress'
    && CARRIER_DEFINITIONS[detected.carrier]?.countries?.includes(country) ? detected.carrier : undefined;
}

// A partner's return: La Poste's of a parcel nobody collected abroad, or one said without its reason.
const SENT_BACK = /^(?:returned \(unclaimed item\)|shipment has been returned to sender\.?)$/i;

const gofoStep = (event: CarrierEvent): ReturnTripScan => ({ code: null, wording: event.description ?? '' });
const startsReturn = (event: CarrierEvent): boolean => SENT_BACK.test(event.description ?? '') || startsGofoReturn(null, event.description ?? '');
/** Whether a scan gives a return up: GOFO can deliver the parcel it was about to send back, another last mile was not seen to. */
const endsReturn = (event: CarrierEvent, since: readonly CarrierEvent[]): boolean =>
  startsGofoReturn(null, since[0]?.description ?? '') && endsGofoReturn(gofoStep(event), since.map(gofoStep));

/**
 * The page's "Estimated delivery time", from `etdFormDate`, spelled so, to `etdToDate`. The page also shows one end alone.
 * It prints both as they come, so a form this cannot read is named as unread.
 */
function plannedDelivery(info: Record<string, unknown>, newestFirst: readonly CarrierEvent[]): Partial<CarrierResult> {
  const end = (value: unknown) => isEmptyDate(value) ? '' : clean(value, 64).replace(/[T ]00:00(?::00(?:\.0+)?)?$/, '');
  const [from, to] = [end(info.etdFormDate), end(info.etdToDate)];
  const estimate = windowEstimate(from, to);
  if (!estimate.expected_delivery) return unreadEstimates({ 'TrackInfo.etdFormDate': from, 'TrackInfo.etdToDate': to });
  return isDayAhead(estimate.expected_delivery, newestFirst, (event) => event.time ?? event.local_time) ? { ...estimate } : {};
}

export function parse(payload: unknown, trackingNumber: string): CarrierResult {
  const number = normalizeYunExpressNumber(trackingNumber);
  if (isRecord(payload) && [1003, 1004].includes(Number(payload.Code))) throw new ChallengeError('YunExpress', 'YunExpress requires its interactive tracking verification');
  if (!isRecord(payload) || !Array.isArray(payload.ResultList)) throw new SchemaError('YunExpress');
  const matches = payload.ResultList.filter((item) => isRecord(item) && item.Id === number);
  if (matches.length !== 1 || !isRecord(matches[0])) throw new SchemaError('YunExpress', 'YunExpress returned a different or ambiguous shipment');
  const item = matches[0];
  if (!isRecord(item.TrackInfo) || !isRecord(item.TrackData)) throw new SchemaError('YunExpress', 'YunExpress returned inconsistent parcel identity');
  // Asked by Aramex New Zealand's label, the tracker names its own waybill and gives the label as the last mile's number.
  const waybill = item.TrackInfo.WaybillNumber;
  const handedOver = ARAMEX_NZ_LABEL.test(number) && typeof waybill === 'string' && YUNEXPRESS_NUMBER.test(waybill)
    && item.TrackInfo.TrackingNumber === number && clean(item.TrackInfo.DestinationCountryCode, 8).toUpperCase() === 'NZ';
  // Asked by a shipper's order number, it names its own waybill and gives the order number beside it.
  const ordered = SHIPPER_ORDER.test(number) && typeof waybill === 'string' && YUNEXPRESS_NUMBER.test(waybill)
    && item.TrackInfo.CustomerOrderNumber === number ? waybill : undefined;
  if (waybill !== number && !handedOver && !ordered) throw new SchemaError('YunExpress', 'YunExpress returned inconsistent parcel identity');
  const info = item.TrackInfo;
  const groups = item.TrackData.ProcessGroupList;
  if (!Array.isArray(groups)) throw new SchemaError('YunExpress');
  if (item.Status === 0 && info.TrackingStatus === 0 && groups.length === 0
    && info.TrackEventCount === 0 && item.TrackData.ChildCount === 0
    && Array.isArray(info.TrackEventDetails) && info.TrackEventDetails.length === 0
    && isRecord(info.LastTrackEvent) && info.LastTrackEvent.TrackingStatus === 0
    && info.LastTrackEvent.ProcessDate === '' && info.LastTrackEvent.ProcessContent === ''
    && info.LastTrackEvent.ProcessLocation === '') throw new NotFoundError('YunExpress');
  // A label or an order number it does not know comes back echoed as the waybill, as an unknown waybill does; any other answer to one names a waybill.
  if ((ARAMEX_NZ_LABEL.test(number) && !handedOver) || (SHIPPER_ORDER.test(number) && !ordered)) throw new SchemaError('YunExpress', 'YunExpress returned inconsistent parcel identity');
  if (!groups.length) throw new IndeterminateError('YunExpress', 'YunExpress returned no parcel scans');
  if (groups.length > 500) throw new SchemaError('YunExpress');
  const last = isRecord(info.LastTrackEvent) ? info.LastTrackEvent : {};
  const lastOffset = /^GMT([+-]\d{2}:\d{2})$/.exec(clean(last.GmtProcessTimezone, 32))?.[1];
  const country = clean(info.DestinationCountryCode, 8).toUpperCase();
  const origin = clean(info.OriginCountryCode, 8).toUpperCase();
  const deliveryNumber = clean(info.TrackingNumber, 64).toUpperCase();
  const declared = deliveryNumber !== number && /^[A-Z0-9]{4,40}$/.test(deliveryNumber) ? deliveryNumber : '';
  const laPosteRelay = country === 'FR' && declared !== '' && (detectCarrierMatch(declared).candidates as string[]).includes('la-poste');
  const emileRelay = country === 'CA' && declared !== '' && (detectCarrierMatch(declared).candidates as string[]).includes('emile');
  const words = (raw: unknown) => clean(raw, MAX_BYTES).split('----')[0]!.replace(/\s+/g, ' ').trim().toLowerCase();
  const relays = (names: (row: string) => boolean) => groups.some((group) => isRecord(group) && Array.isArray(group.ProcessDetailList)
    && group.ProcessDetailList.some((raw) => isRecord(raw) && names(words(raw.ProcessContent))));
  const cttRelay = (country === 'ES' || country === 'PT') && ((declared !== '' && (detectCarrierMatch(declared).candidates as string[]).includes('ctt-express'))
    || relays((row) => namesCttExpress(row, declared !== '')));
  const cttRow = (description: string) => cttRelay && isCttExpressRow(words(description));
  const evriRelay = country === 'GB' && relays(namesEvri);
  const utcRow = (description: string) => cttRow(description) || (evriRelay && isEvriRow(words(description)));
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  const contents: string[] = [];
  let scans = 0;
  let current: ClassifiedStatus | undefined;
  let decider: CarrierEvent | undefined;
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group.ProcessDetailList) || !group.ProcessDetailList.length) throw new SchemaError('YunExpress');
    for (const raw of group.ProcessDetailList) {
      if (!isRecord(raw) || typeof raw.ProcessContent !== 'string' || ++scans > 500) throw new SchemaError('YunExpress');
      const content = clean(raw.ProcessContent, MAX_BYTES);
      contents.push(content);
      const rawTime = clean(raw.ProcessDate, 64);
      // The feed joins wording and place with "----". A relayed line can give
      // a dash as its place, which runs into the divider and is no place. A
      // wording ending in a dash before an empty place reads the same, so the
      // newest row takes the split its latest-scan record confirms.
      let dashes = 0;
      while (dashes < content.length && content[content.length - 1 - dashes] === '-') dashes += 1;
      const splits = [...new Set([dashes > 4 ? content.length - dashes : content.lastIndexOf('----'), content.lastIndexOf('----')])]
        .map((divider) => ({
          fullDescription: clean(divider < 0 ? content : content.slice(0, divider), MAX_BYTES),
          fullLocation: divider < 0 ? '' : clean(content.slice(divider + 4), MAX_BYTES),
        }));
      // Only the separately described latest scan supplies a verified offset.
      // Storage/creation timezone fields say nothing about earlier scan clocks.
      const isLast = (split: { fullDescription: string; fullLocation: string }) => rawTime === last.ProcessDate
        && split.fullDescription === clean(last.ProcessContent, MAX_BYTES) && split.fullLocation === clean(last.ProcessLocation, MAX_BYTES);
      const { fullDescription, fullLocation } = (events.length === 0 ? splits.find(isLast) : undefined) ?? splits[0]!;
      const description = withoutParcelNumber(clean(withoutMarkup(fullDescription), 500));
      const location = /^-+$/.test(fullLocation) || isPartnerState(fullLocation) || isYunExpressDataRecord(description) ? ''
        : withoutRepeatedParts(clean(withoutMarkup(fullLocation), 200));
      // The portal can list an older row with a place but no wording. It names
      // no status, so it is skipped; the newest row must still say something.
      if (!description && events.length) continue;
      if (!description) throw new SchemaError('YunExpress', 'YunExpress returned an empty scan');
      const exactLast = isLast({ fullDescription, fullLocation });
      const utc = (laPosteRelay && LA_POSTE_UTC.has(words(description))) || (exactLast && cttRow(description));
      // The record states China's offset for China Post's latest scan, also when it is the
      // destination post's, which keeps that post's clock (dateChinaPostScans).
      const abroad = lastOffset === CHINA_OFFSET && chinaPostRelay(description) && chinaPostDestinationScan(description);
      const clock = eventClock(rawTime, utc ? '+00:00' : exactLast && !abroad ? lastOffset : undefined);
      if (events.length === 0 && !exactLast) throw new IndeterminateError('YunExpress', 'YunExpress latest summary does not match its first scan');
      const key = JSON.stringify([clock, description, location]);
      if (seen.has(key)) continue;
      seen.add(key);
      const classified = yunExpressStatus(description, exactLast ? last.TrackingStatus : undefined);
      const placeless = destinationPreAdvice(description, location, country) ?? originPickup(description, location, country, origin);
      const event: CarrierEvent = { ...(placeless ? placeless(clock) : { ...clock, location }), description,
        ...(classified ? { stage: classified.stage } : {}) };
      // A relayed notice leaves the status to the scan before it.
      if (!decider && (classified || !isYunExpressNotice(description))) {
        current = classified;
        decider = event;
      }
      events.push(event);
    }
  }
  if (!events.length) throw new IndeterminateError('YunExpress');
  if (laPosteRelay) dropLaPosteCopies(events);
  keepBrokerAfterClearance(events);
  // iMile's parcel back at its station after a run that never reached it is no attempt.
  readImileStationReturns(events);
  // DHL's relayed loading of the round's vehicle, told from a trunk run's by the scan before it.
  if (decider && readDhlRoundLoading(events).has(decider)) current = { status: 'out_for_delivery', stage: 'out_for_delivery' };
  if (decider && current && decider.stage !== current.stage && decider.stage === 'in_transit') current = { status: 'in_transit', stage: 'in_transit' };
  // A parcel its sender brings to the origin facility has no pick-up: that facility's arrival, the first scan to move
  // it, is YunExpress taking it in.
  const first = [...events].reverse().find((event) => event.stage && event.stage !== 'registered' && event.stage !== 'pending');
  if (first?.stage === 'in_transit' && /^arrived at origin facility$/i.test(first.description ?? '')) {
    first.stage = 'accepted';
    if (first === decider) current = { status: 'in_transit', stage: 'accepted' };
  }
  if (decider?.stage_source === 'none' && current) current = { status: current.status, stage: decider.stage as ClassifiedStatus['stage'] };
  // A last mile sending the parcel back moves it on with the words of the way out.
  if (readReturnLeg(events, startsReturn, endsReturn) && decider && current && !startsReturn(decider)) {
    const stage = returnLegStage(current.stage);
    current = { status: languageStageStatus(stage), stage };
  }
  if (Array.isArray(info.TrackEventDetails) && info.TrackEventDetails.length > scans) {
    throw new IndeterminateError('YunExpress', 'YunExpress returned incomplete parcel history');
  }
  const domestic = /^[A-Z]{2}$/.test(country) && origin === country;
  const noticed = datePartnerNotices(events, utcRow);
  const landed = dateArrivalAirport(country === 'PT' ? dateCttPortugalSteps(noticed, cttRow) : noticed, info.DestAirport, country);
  const dated = datePlacedLatest(dateEmileScans(unlabelJAndTAuScans(officesAsPlaces(dateDestinationLeg(dateChinaPostScans(dateOriginLeg(landed), country), lastOffset, domestic, utcRow(events[0]!.description ?? '') ? mainZone(country) : null)), country), emileRelay), country);
  // Each step dates the scans in place, one for one.
  const decided = decider && dated[events.indexOf(decider)];
  const latest = dated[0]!;
  const classified = current;
  // A partner's relayed row can link its contact page with its own reference,
  // the only place the reply gives it; it counts once a carrier owns it.
  const linked = declared ? undefined : contactReference(contents);
  const linkedCarrier = linked && linked !== number ? contactPartner(info.AdditionalNotes, linked, country) : undefined;
  // Asked by Aramex New Zealand's label, the reply gives that label as the last mile's number: the parcel is Aramex
  // New Zealand's to deliver under the number asked, and YunExpress's scans are the leg before.
  const handoff = handedOver ? number : declared || (linkedCarrier ? linked! : '');
  const partner = handedOver ? 'aramex-nz' : declared ? linkedPartner(info.AdditionalNotes, declared) : linkedCarrier;
  // The consignee, else the name the latest event carries.
  const consignee = isRecord(info.ConsigneeInfo) ? info.ConsigneeInfo : {};
  const receiverName = clean(consignee.name, 120) || clean(last.ConsigneeName, 120);
  const receiverAddress = clean(consignee.address, 300);
  const stage = classified?.stage;
  // The first event is the exact latest event, so its code belongs to it.
  const status = classified?.status ?? yunExpressCodeStatus(last.TrackingStatus) ?? 'unknown';
  const leftAt = stage === 'delivered' ? hualeiLeftAt(decided?.description) : '';
  return { ...(ordered ? { canonical_tracking_number: ordered } : {}), status, ...(stage ? { current_stage: stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null,
    ...(receiverName ? { receiver_name: receiverName } : {}), ...(receiverAddress ? { receiver_address: receiverAddress } : {}),
    ...(stage === 'delivered' && decided?.time ? { delivered_at: decided.time } : {}), ...(leftAt ? { delivery_note: leftAt } : {}),
    ...(status === 'delivered' || stage?.startsWith('return') ? {} : plannedDelivery(info, dated)),
    ...(handoff ? { delivery_tracking_number: handoff, ...(partner ? { delivery_carrier: partner } : {}) } : {}),
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}), events: dated.slice(0, 100) };
}

/** Time a retry needs for tier 2 to replay the session a refused tier 3 page saved. */
const TRAWL_RETRY_MS = 8_000;

/** The tracker's codes for a lookup sent without its slide check's answer, and with one it does not take. */
const CHECK_CODES: ReadonlySet<string> = new Set(['1003', '1004']);
const CHECK_REASON = 'verification_required';

/**
 * A refused API call: the firewall's, or the tracker asking the visitor for its slide check, an HTTP 400 whose body
 * carries its code. The adapter leaves that check alone.
 */
function refusal(status: number, body: string | null): ChallengeError | UpstreamHttpError {
  if ([401, 403, 405].includes(status)) return new ChallengeError('YunExpress', 'YunExpress rejected the browser tracking request', { status });
  let reply: unknown;
  try { reply = body && body.length <= MAX_BYTES ? JSON.parse(body) : undefined; } catch { /* No reply of the tracker's. */ }
  return isRecord(reply) && CHECK_CODES.has(clean(reply.Code, 8))
    ? new ChallengeError('YunExpress', 'YunExpress asks every visitor for a slide check', { status, reason: CHECK_REASON })
    : new UpstreamHttpError('YunExpress', status);
}

/** Whether the firewall refused a fresh browser, which the next one often passes, unlike the tracker's own check. */
const firewallRefused = (error: unknown): boolean => error instanceof ChallengeError && error.reason !== CHECK_REASON;

/** A later captured reply is final; never silently reuse an earlier success. */
export function parseCaptured(page: TrawlScrapeResponse, number: string): CarrierResult {
  const capture = page.capturedResponses.filter((entry) => entry.url === API).at(-1);
  if (!capture) throw new TransportError('YunExpress', 'The browser service did not capture YunExpress history');
  const body = capture.body === null || !capture.base64Encoded ? capture.body : Buffer.from(capture.body, 'base64').toString('utf8');
  if (capture.status >= 400) throw refusal(capture.status, body);
  if (capture.status !== 200 || capture.truncated || capture.error || body === null || body.length > MAX_BYTES) throw new IndeterminateError('YunExpress', 'The browser returned incomplete YunExpress history');
  let payload: unknown;
  try { payload = JSON.parse(body); } catch (error) { throw new SchemaError('YunExpress', 'YunExpress returned unreadable tracking JSON', { cause: error }); }
  return parse(payload, number);
}

function localBrowser(number: string, executablePath: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  return withLocalBrowser({ provider: 'YunExpress', executablePath, signal, timeoutMs }, async ({ browser, signal: session, remainingMs }) => {
    let rejectHistory!: (error: unknown) => void;
    let resolveHistory!: (result: CarrierResult) => void;
    let settled = false;
    const history = new Promise<CarrierResult>((resolve, reject) => { resolveHistory = resolve; rejectHistory = reject; });
    void history.catch(() => {});
    const fail = (error: unknown) => { if (!settled) { settled = true; rejectHistory(error); } };
    // A reply that arrives after the lookup ended is never history.
    session.addEventListener('abort', () => { settled = true; }, { once: true });
    const page = await browser.newPage({ locale: 'en-US' });
    // Request interception makes the same fresh session receive API 405.
    // Observe response events without altering the browser's network requests.
    page.on('response', async (response: BrowserResponse) => {
      if (settled || response.url() !== API || response.request().method() !== 'POST') return;
      try {
        const body = response.request().postDataJSON() as unknown;
        if (!isRecord(body) || !Array.isArray(body.NumberList) || body.NumberList.length !== 1 || body.NumberList[0] !== number) throw new SchemaError('YunExpress', 'The browser submitted a different parcel');
        if (response.status() !== 200) throw refusal(response.status(), await response.text().catch(() => null));
        if (Number(response.headers()['content-length']) > MAX_BYTES) throw new SchemaError('YunExpress', 'YunExpress returned excessive tracking data');
        const bytes = await response.body();
        if (bytes.length > MAX_BYTES) throw new SchemaError('YunExpress', 'YunExpress returned excessive tracking data');
        const result = parse(JSON.parse(bytes.toString('utf8')) as unknown, number);
        if (!settled) { settled = true; resolveHistory(result); }
      } catch (error) { fail(error instanceof SyntaxError ? new SchemaError('YunExpress', 'YunExpress returned unreadable tracking JSON', { cause: error }) : error); }
    });
    // A firewall that refuses the browser's preflight leaves the call without a response: the page shows nothing and sends
    // no other, so waiting on would only keep the next lookups from the browser they share. A call the page takes back
    // itself, to send it anew, is no refusal.
    page.on('requestfailed', (request: BrowserRequest) => {
      if (request.url() === API && request.method() === 'POST' && request.failure()?.errorText !== 'net::ERR_ABORTED') fail(new TransportError('YunExpress', 'The browser\'s tracking request to YunExpress failed'));
    });
    const navigation = page.goto(yunExpressTrackingUrl(number), { waitUntil: 'domcontentloaded', timeout: remainingMs() }).then((response) => {
      if (!response || response.status() !== 200) throw new TransportError('YunExpress', 'YunExpress tracking page is unavailable');
      return history;
    });
    void navigation.catch(() => {});
    return await Promise.race([navigation, history]);
  });
}

export class YunExpressTracker {
  constructor(private readonly options: { trawl?: TrawlClient | null; executablePath?: string | null; fetcher?: typeof fetch; recorder?: StepRecorder } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeYunExpressNumber(raw);
    const budgetMs = context.budgetMs ?? 45_000;
    if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new TypeError('YunExpress timeout must be positive');
    if (!this.options.trawl && !this.options.executablePath) throw new ChallengeError('YunExpress', 'YunExpress requires a configured tracking browser');
    // While the tracker asks every visitor for its check, or the firewall refuses every browser, lookups leave the page.
    const rest = new PageRest('yunexpress', this.options.executablePath || this.options.trawl);
    const local = ({ signal, remainingMs }: { signal: AbortSignal; remainingMs: number }) => rest.read('YunExpress', () =>
      localBrowser(number, this.options.executablePath!, signal, Math.min(60_000, Math.max(1, Math.floor(remainingMs)))));
    return runSteps({ carrier: 'yunexpress', budgetMs, signal: context.signal, recorder: this.options.recorder ?? NOOP_RECORDER }, [
      // The shared launcher serves a lookup for at most 60 s; a longer budget gives the browser that much.
      { id: 'browser', enabled: Boolean(this.options.executablePath), run: local },
      // YunExpress's firewall now and then refuses the API call of a fresh browser, and lets the next one through.
      { id: 'retry', enabled: Boolean(this.options.executablePath), recovers: (error) => firewallRefused(error) && !rest.resting, run: local },
      // Keep the local runtime primary. Service capture needs the matching
      // decoded-response hook and is used only without local Chromium. The
      // service skips tier 2 until it holds a session for the site, which only
      // a tier 3 page saves, so tier 3 is allowed.
      { id: 'trawl', enabled: !this.options.executablePath && Boolean(this.options.trawl), run: ({ signal, remainingMs }) => rest.read('YunExpress', async () => {
        const started = Date.now();
        const read = (budgetMs: number) => {
          const timeoutMs = Math.max(1, Math.min(25_000, Math.floor(budgetMs)));
          return this.options.trawl!.scrape({ url: yunExpressTrackingUrl(number), skipHttp: true, maxTier: 3,
            maxTimeout: timeoutMs, captureResponses: [API], settleTimeout: 5_000 }, {
            provider: 'TRAWL while fetching YunExpress', timeoutMs, maxBytes: 2_000_000, fetcher: this.options.fetcher, signal });
        };
        const page = await read(remainingMs);
        try { return parseCaptured(page, number); } catch (error) {
          // YunExpress's firewall often refuses the API call of a fresh tier 3 page. The page
          // still leaves the service the site's session, and tier 2 replays it with that call.
          const left = remainingMs - (Date.now() - started);
          if (!firewallRefused(error) || page.tier !== 3 || left < TRAWL_RETRY_MS) throw error;
          signal.throwIfAborted();
          return parseCaptured(await read(left), number);
        }
      }) },
    ]);
  }
}

export const adapter: AdapterFactory = (environment: AdapterEnvironment) => {
  const tracker = new YunExpressTracker({ trawl: environment.trawl, executablePath: environment.browserExecutablePath,
    fetcher: environment.fetcher, recorder: environment.recorder });
  return { id: 'yunexpress', recordsSteps: true, steps: ['browser', 'retry', 'trawl'], track: (input, context) => tracker.fetch(input.number, context),
    recognizeWithBrowser: (number, context) => recognizeFromBrowserLookup(() => tracker.fetch(number, context)) };
};
