
import { DateTime, IANAZone } from 'luxon';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { accepted, recognizeFromLookup } from '../../core/adapter/index.js';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { partnerNumberOwner } from '../../core/catalog/partners.js';
import { isValidS10TrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import { roundCourierFields, sinceLastMove } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { standingReturn } from '../../core/status/returnLeg.js';
import { countryCode, countryTimeZone, firstOccurrence, isoTime } from '../../core/time/index.js';
import { clean, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { airportTimeZone, locatePlace, placeTimeZone } from '../../places/index.js';
import { readImileStationReturns } from '../imile/status.js';
import { PRE_ADVICE_WORDING, PRE_ADVICE_ZONE } from '../swiss-post/clock.js';
import { readAgentAfterRelease } from './customs.js';
import { fourPxStatus } from './status.js';

const ENDPOINT = 'https://track.4px.com/track/v2/front/listTrackV3';

export function normalizeFourPxNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (!/^[A-Z0-9]{8,40}$/.test(number)) throw new InvalidInputError('4PX', '4PX requires an alphanumeric parcel reference');
  // Readers give an LP reference without its CN, which 4PX's tracker asks for.
  if (/^LP1\d{12}$/.test(number)) return `${number}CN`;
  // Readers type 4PX's own numbers with the P and the X swapped.
  return /^4XP\d{13}CN$/.test(number) ? `4PX${number.slice(3)}` : number;
}

function eventTime(raw: Record<string, unknown>): Pick<CarrierEvent, 'time'> & { local_time?: string } {
  const local = clean(raw.tkDateStr, 64);
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(local)) throw new SchemaError('4PX', '4PX returned an invalid scan time');
  const zone = clean(raw.tkTimezone, 64);
  const offset = /^UTC([+-]\d{2}:\d{2})$/.exec(zone)?.[1];
  // Some partners' scans name a zone instead ("UTCAmerica/Vancouver").
  const named = /^UTC([A-Z][A-Za-z_]*(?:\/[A-Za-z0-9_+-]+)+)$/.exec(zone)?.[1];
  if (zone && !offset && !named && zone !== 'UTC') throw new SchemaError('4PX', '4PX returned an invalid scan offset');
  // The displayed time and offset form one pair. tkDate encodes different
  // clock digits and must not replace the portal's per-scan local timestamp.
  const wall = local.replace(' ', 'T');
  const parsed = named ? firstOccurrence(DateTime.fromISO(wall, { zone: IANAZone.isValidZone(named) ? named : 'UTC' }))
    : DateTime.fromISO(`${wall}${offset ?? (zone === 'UTC' ? 'Z' : '')}`, { setZone: true, zone: 'UTC' });
  if (!parsed.isValid) throw new SchemaError('4PX', '4PX returned an invalid scan time');
  // A zone name the clock database does not know leaves the scan's clock local.
  const placed = Boolean(zone) && (!named || IANAZone.isValidZone(named));
  const iso = parsed.toISO({ suppressMilliseconds: true, includeOffset: placed });
  return placed ? { time: iso } : { local_time: iso };
}

// The contact card opens with the last-mile provider's name, and also lists
// its website. Only the catalog carrier both agree on is kept, never the
// card's phone numbers or addresses.
function partnerOf(card: unknown): string | undefined {
  if (!isRecord(card) || typeof card.contact !== 'string') return undefined;
  const name = clean(/^\s*【服务商】([^\n【]+)/.exec(card.contact.slice(0, 1000))?.[1], 80);
  return name ? carrierIdFromPartner(name, clean(card.website, 200)) : undefined;
}

// 4PX's feed also answers its delivery partner's number and then gives it as the server's code.
// Without a contact card the number's owner is the partner: the one carrier detection claims it
// for, and for a postal item only while the parcel leaves from the issuing post's country, as
// DHL's number for a parcel 4PX's German warehouse packs.
function numberOwner(number: string, serverCode: string, origin: string): string | undefined {
  if (serverCode !== number) return undefined;
  const owner = partnerNumberOwner('four-px', number);
  return owner && (!isValidS10TrackingNumber(number) || number.endsWith(origin)) ? owner : undefined;
}

// 4PX sends a partner the order data when its facility measures the parcel and
// records that on the facility's clock, but labels the row with the partner's
// zone: "Order information has been transmitted to dpd." reads three seconds
// after the +08:00 measurement, labelled +02:00.
const TRANSMITTED = /^order information has been transmitted to /i;
// So is its wait at the origin facility for the line haul ("Waiting for pick up"): labelled with the
// destination's zone, it came seconds after the facility's measurement on the facility's clock. USPS's label comes
// under the code too, at its office and on that office's clock.
const WAITING_AT_ORIGIN = 'FPX_O_NM';
const LABEL = /\blabel\b/i;
// Swiss Post's notice that a letter will shortly be handed over, which 4PX relays under Swiss Post's zone,
// carries the sending system's Beijing wall clock, as Swiss Post's own reply does (see its clock.ts): on a
// letter to Switzerland both listed it at 02:19:25, Swiss Post's under +01:00, 4PX's relay too.

// On some lines 4PX writes its own milestones, to the minute, on the facility's clock but labels
// them with the destination's zone, even its departure from the origin airport and its pickups in
// Hong Kong. On a parcel to Saudi Arabia, "Last mile pick up" and "Linehaul transit" read under
// +03:00 hours after the replies that first listed them, and the reply's own epoch reads every row
// on the facility's clock. A departure or a row placed at the origin under a zone other than the
// facility's marks that zone as such a label. On other lines the departure keeps the facility's
// zone, and an arrival under the destination's zone reads on the destination's clock.
const ORIGIN_DEPARTURE = 'FPX_M_DFOA';
// The flight's rows relayed without a code share the departure's clock and label: its estimated departure read minutes
// before the departure's digits under the same zone.
const FLIGHT_ROW = /^(?:estimated time of (?:departure|arrival)|goods have been loaded)$/i;
const AT_ORIGIN = /hong\s*kong|china/i;
const OFFSET_LABEL = /^UTC[+-]\d{2}:\d{2}$/;

/** The destination's zone 4PX puts on its facility-clock milestones, when a row at the origin carries it. */
function stampedZone(tracks: unknown[], facility: string | undefined): string | undefined {
  if (!facility) return undefined;
  return tracks.map((raw) => {
    if (!isRecord(raw)) return '';
    const code = clean(raw.tkCode, 64);
    const zone = clean(raw.tkTimezone, 64);
    const origin = code === ORIGIN_DEPARTURE || AT_ORIGIN.test(clean(raw.tkLocation, 200));
    return origin && code.startsWith('FPX_') && OFFSET_LABEL.test(zone) && zone !== facility ? zone : '';
  }).find(Boolean);
}

// At a town in Saudi Arabia those rows, the last-mile pickup and the line haul, start from the courier's clock there,
// taken for UTC on the way to the facility's: on the facility's clock each came three hours, to the minute, after
// Naqel's own scan of the same step.
const SAUDI_ZONE = 'Asia/Riyadh';

/** The time of such a row at a town in Saudi Arabia. */
function saudiMilestone(raw: Record<string, unknown>, facility: string, country: string, location: string): { time: string } | undefined {
  if (country !== 'SA' || placeZone(location, country) !== SAUDI_ZONE) return undefined;
  const digits = DateTime.fromISO(eventTime({ ...raw, tkTimezone: facility }).time ?? '', { zone: 'UTC' });
  const time = digits.isValid ? digits.setZone(SAUDI_ZONE, { keepLocalTime: true }).toISO({ suppressMilliseconds: true }) : null;
  return time ? { time } : undefined;
}

// 4PX's own record that a returned parcel is back from the destination
// country, written at its origin facility. It comes without a zone; on the
// destination's clock it reads hours after the reply that lists it.
const BACK_FROM_ABROAD = 'FPX_O_RTOC';

// 4PX copies La Poste's arrival in France and its transit there with La
// Poste's UTC digits under Paris's offset, two hours early in summer: arrived
// at destination at Roissy, handled by local carrier, transport to delivery
// centre. Those copies keep La Poste's seconds; 4PX's own transport rows, to
// the minute, and the delivery round's copies show Paris's clock.
const LA_POSTE_TRANSIT = /^(?:arrived at destination|handled by local carrier|transport to delivery cent(?:re|er))\.?$/i;
const PARIS_LABEL = /^UTC\+0[12]:00$/;

/** A copy of La Poste's arrival or transit scan on a parcel to France, whose digits are UTC. */
function laPosteTransitCopy(raw: Record<string, unknown>, description: string, country: string): boolean {
  return country === 'FR' && LA_POSTE_TRANSIT.test(description) && PARIS_LABEL.test(clean(raw.tkTimezone, 64))
    && !clean(raw.tkDateStr, 64).endsWith(':00');
}

/** A transport row between La Poste's sites on a parcel to France, to the minute: Paris's clock, in winter under its summer offset too. */
function laPosteTransport(raw: Record<string, unknown>, description: string, country: string): { time: string } | undefined {
  const local = clean(raw.tkDateStr, 64).replace(' ', 'T');
  if (country !== 'FR' || !LA_POSTE_TRANSIT.test(description) || !PARIS_LABEL.test(clean(raw.tkTimezone, 64)) || !local.endsWith(':00')) return undefined;
  const time = isoTime(local, 'Europe/Paris')?.iso;
  return time ? { time } : undefined;
}

// USPS's step between two facilities names no place and is on the clock of the facility the item left (see its
// adapter). 4PX relays its digits under Eastern time's offset, whatever facility that is.
const USPS_BETWEEN_SITES = /^in transit to next facility\.?$/i;

// Singapore Post writes the destination post's scans on that post's wall clock with Singapore's offset (see its
// adapter), and 4PX copies both: an arrival in India read hours before Singapore Post's own row of it, at the same digits.
const SINGAPORE_LABEL = 'UTC+08:00';
const SINGAPORE_DESPATCH = /^despatched to overseas\b/i;

/** Whether Singapore Post carries the parcel abroad: 4PX's contact card names it, or the item has its number. */
function throughSingapore(partner: string | undefined, numbers: string[], country: string): boolean {
  return /^[A-Z]{2}$/.test(country) && country !== 'SG'
    && (partner === 'singapore-post' || numbers.some((number) => number.endsWith('SG') && isValidS10TrackingNumber(number)));
}

// Asendia Hong Kong, which flies parcels for 4PX, dates its label and manifest
// in UTC, as Yanwen relays them, and 4PX labels those digits with the
// destination's offset: a label made as 4PX's facility measured the parcel
// reads two hours before the measurement, at the same seconds.
const ASENDIA = /^asendia hong kong$/i;

// 4PX can list a partner's scan twice: on the partner's clock, and with UTC digits under
// the same offset, the offset earlier at the same seconds. A partner's order made as the
// facility measures the parcel reads one second after the measurement on the partner's
// clock, and hours before the pickup in UTC digits. A scan whose digits are its twin's UTC
// time is that copy, and is left out.
function twin(digits: string, raw: Record<string, unknown>): string {
  return JSON.stringify([digits, clean(raw.tkTimezone, 64), clean(raw.tkDesc, 1000), clean(raw.tkLocation, 200), clean(raw.tkCode, 64)]);
}

/** How a UTC-digit copy of each scan with an offset other than zero would read. */
function utcCopies(tracks: unknown[]): Set<string> {
  const copies = new Set<string>();
  for (const raw of tracks) {
    if (!isRecord(raw)) continue;
    const offset = /^UTC([+-]\d{2}:\d{2})$/.exec(clean(raw.tkTimezone, 64))?.[1];
    const at = offset && !/^[+-]00:00$/.test(offset)
      ? DateTime.fromISO(`${clean(raw.tkDateStr, 64).replace(' ', 'T')}${offset}`, { zone: 'UTC' }) : null;
    if (at?.isValid) copies.add(twin(at.toFormat('yyyy-MM-dd HH:mm:ss'), raw));
  }
  return copies;
}

/** The offset 4PX's own facility scans (`FPX_C_…`) carry, if any. */
function facilityZone(tracks: unknown[]): string | undefined {
  return tracks.map((raw) => (isRecord(raw) && clean(raw.tkCode, 64).startsWith('FPX_C_') ? clean(raw.tkTimezone, 64) : ''))
    .find((zone) => /^UTC[+-]\d{2}:\d{2}$/.test(zone));
}

// 4PX labels some partners' rows, and its own at the airport of arrival, with a fixed offset: the country's summer one,
// kept all winter. Evri's rows came under +01:00, DHL's and those at Paris's airport under +02:00, and Canada Post's
// under -04:00 from Montréal to Burnaby, each with the digits of the partner's own tracker on the place's clock.
const CANADA_LABEL = -4 * 60;
// Canada Post dates the shipper's announcement and a new delivery date on Ottawa's clock, whatever place it names.
const CANADA_POST_NOTICE = /^(?:electronic information submitted by shipper|expected delivery date updated)\.?$/i;
const NOTICE_ZONE = 'America/Toronto';
// Codes 4PX files a delivering partner's rows under. A row of 4PX's own without a place can come from a hub in a
// neighbour country whose winter clock is the destination's summer one.
const PARTNER_ROW = /^FPX_(?:O_|S_|M_IT$|D_(?:SD|FD|HQ)$)/;
const CENTRAL_EUROPE = 60;

/** The zone's offset at the wall clock, and its summer one that year, in minutes. */
function zoneOffsets(wall: string, zone: string): { now: number; summer: number } | null {
  const local = isoTime(wall, zone);
  if (!local) return null;
  const at = DateTime.fromMillis(local.timestamp, { zone });
  return { now: at.offset, summer: Math.max(at.set({ month: 1, day: 1 }).offset, at.set({ month: 7, day: 1 }).offset) };
}

/** The clock of the scan's place: an airport's, or a town's of the destination country. */
function placeZone(location: string, country: string): string | null {
  if (!location) return null;
  const airport = airportTimeZone(location);
  if (airport || !/^[A-Z]{2}$/.test(country)) return airport;
  const place = locatePlace(location.replace(new RegExp(`,\\s*${country}$`), ''), { countries: [country] });
  return place?.precision === 'city' && place.country === country ? placeTimeZone(place) : null;
}

/** Scans under such a label keep their wall clock on the place's own, or the destination's when they name none. */
function onOwnWinterClock(events: CarrierEvent[], country: string): CarrierEvent[] {
  const home = countryTimeZone(country);
  const read = events.map((event) => {
    const shown = event.time ? DateTime.fromISO(event.time, { setZone: true }) : null;
    const wall = shown?.toISO({ includeOffset: false, suppressMilliseconds: true });
    if (!shown || !wall) return { event };
    const canada = country === 'CA' && shown.offset === CANADA_LABEL;
    const location = countryCode(event.location) === country ? '' : event.location ?? '';
    // The clock of the row's own place, which a row near it without a known town borrows; a notice's says nothing of the place.
    const town = placeZone(location, country) ?? undefined;
    const placed = canada && CANADA_POST_NOTICE.test(event.description ?? '') ? NOTICE_ZONE : town;
    const zone = placed ?? (location ? null : home);
    if (!zone) return { event, wall, canada };
    const offsets = zoneOffsets(wall, zone);
    if (!offsets || shown.offset === offsets.now) return { event, zone: town };
    const known = placed || PARTNER_ROW.test(event.provider_code ?? '') || offsets.now === CENTRAL_EUROPE;
    const summerLabel = shown.offset === offsets.summer && known;
    return { event: summerLabel || (canada && placed) ? { ...event, time: isoTime(wall, zone)!.iso } : event, zone: town };
  });
  // A Canada Post row without a town the gazetteer knows is on the clock of the row nearest to it, the older one first.
  return read.map(({ event, wall, canada }, index) => {
    if (!wall || !canada) return event;
    const near = [...read.slice(index + 1), ...read.slice(0, index).reverse()].find((other) => other.zone)?.zone;
    return near ? { ...event, time: isoTime(wall, near)?.iso ?? event.time } : event;
  });
}

// A partner's qualifier left on its wording, as DPD's `NABN` or `SHOP`
// ("…Notification was left._nabn").
const QUALIFIER = /(?<=[a-z.])_[a-z]{2,8}$/i;
// NZ Post's own record that names no step, relayed with its event code leading the sentence as its other rows are
// ("Cbin internal code only"). It is no scan: left out, so it never stands as the parcel's last status.
const INTERNAL_ONLY = /^(?:[a-z][a-z0-9]{1,7} )?internal code only\.?$/i;
// Rows without a code that tell a reader nothing: a partner's placeholder, in its spelling, and GLS Spain's proof of
// delivery filed at its agency. They stay when the history holds nothing else.
const DESK_ROW = /^(?:common pracel status|pod anotado en dst)$/i;

/**
 * A partner's pickup-shop record relayed as a scan's wording: the shop's
 * fields, then `_` and their names (`store_type;pudo_id;pudo_name;…`), in any
 * case. It is no scan; the shop's name and town are the pickup point, and
 * without a name there is none.
 */
function shopRecord(description: string): { point?: string } | undefined {
  const [values, names] = description.split(/_(?=store_type;)/i);
  if (!names || !/(?:^|;)pudo_[a-z]+(?:;|$)/i.test(names)) return undefined;
  const fields = values!.split(';');
  const field = (name: string) => clean(fields[names.toLowerCase().split(';').indexOf(name)], 120);
  const shop = field('pudo_name');
  return shop ? { point: [shop, field('city')].filter(Boolean).join(', ') } : {};
}

// GLS Spain's delivery row, relayed whole, ends with who signed: an identity document's number, left out, and a name ("… DNI:… NOMBRE:…").
const SIGNER = /\s*\bdni:.*?(?:\bnombre:\s*(.*))?$/i;
// A GLS point signs with PS, its number and its name: the parcel waits there for the recipient, whatever 4PX's code says.
const SIGNED_BY_POINT = /\bdni:.*\bnombre:\s*ps \d+\s*-\s*(.+)$/i;
const DELIVERED: ReadonlySet<string> = new Set(['FPX_S_OK', 'FPX_S_OKSC']);
const AT_POINT = { status: 'out_for_delivery', stage: 'ready_for_pickup', source: 'carrier_map' } as const;

// The arrival at the customs' bonded warehouse and the release from it can carry one second, the arrival listed as the
// newer: a parcel is there before it is released.
const BONDED_ARRIVAL = 'FPX_I_PTCO';
const RELEASED = 'FPX_I_RCUK';
// The clearance agent taking the parcel over from the airline.
const AGENT_RECEIPT = 'FPX_M_CRSD';

/** The scans, newest first, with an arrival at the bonded warehouse put before the release of the same instant. */
function releasedLast(events: CarrierEvent[]): CarrierEvent[] {
  const ordered = [...events];
  for (let index = 1; index < ordered.length; index += 1) {
    const [newer, older] = [ordered[index - 1]!, ordered[index]!];
    if (newer.provider_code === BONDED_ARRIVAL && older.provider_code === RELEASED && newer.time && newer.time === older.time) {
      [ordered[index - 1], ordered[index]] = [older, newer];
    }
  }
  return ordered;
}

// 4PX's pickup (`FPX_C_SPLS`) is its taking the parcel from the seller. Listed after its facility sent the
// parcel on to the partner ("Depart from facility to service provider"), it is the partner collecting it there.
const PICKED_UP = 'FPX_C_SPLS';
const TO_PARTNER = 'FPX_C_ADFF';

/** The scans, newest first, with a pickup listed after the facility sent the parcel to the partner read as transit. */
function collectedByPartner(events: CarrierEvent[]): CarrierEvent[] {
  let departure = -1;
  events.forEach((event, index) => { if (event.provider_code === TO_PARTNER) departure = index; });
  return events.map((event, index) => (index < departure && event.provider_code === PICKED_UP
    ? { ...event, stage: 'in_transit', stage_source: 'carrier_map' } : event));
}

// The scans of the courier that carries a parcel back to 4PX's client: its pickup and its delivery come under the codes
// of the return, its centres and its round under `FPX_O_REA`, some relayed rows without a code.
const HANDED_BACK = 'FPX_C_BTC';
const COURIER_BACK = /^(?:FPX_(?:R_[A-Z]+|O_REA|C_BTC))?$/;

/**
 * Reads the courier's scans after 4PX handed the parcel back to its client, the sender, as that return, in place, of a
 * list newest first: its delivery is the sender's, and the parcel never goes to its recipient. Another code of 4PX's
 * sends the parcel out again. Returns whether the return stands.
 */
function readCourierBack(scans: CarrierEvent[]): boolean {
  const back = standingReturn(scans, (scan) => scan.provider_code === HANDED_BACK, (scan) => !COURIER_BACK.test(scan.provider_code ?? ''));
  for (const scan of scans.slice(0, Math.max(back, 0))) Object.assign(scan, { stage: 'returned', stage_source: 'carrier_map' });
  return back >= 0;
}

// The steps after which an earlier delivery's signer is no longer the parcel's.
const WENT_ON: ReadonlySet<string> = new Set(['accepted', 'in_transit', 'customs', 'out_for_delivery', 'failed_attempt']);

/**
 * Whether the point named just before the scan at `named`, of scans newest first, is where the parcel waits or was
 * collected: it has not moved since, or its only wait came after. DPD names the shop at the missed delivery already.
 */
function waitsAt(scans: readonly CarrierEvent[], named: number): boolean {
  const moved = sinceLastMove(scans).length;
  const waits = (part: readonly CarrierEvent[]) => part.some((scan) => scan.stage === 'ready_for_pickup');
  return named <= moved || (waits(scans.slice(0, moved)) && !waits(scans.slice(moved)));
}

// 4PX can write a US partner's postcode twice at the end of the place: "Example Town,CA,90058 90058".
const DOUBLED_POSTCODE = /(^|[\s,])(\d{4,10}) \2$/;

export function parse(payload: unknown, trackingNumber: string): CarrierResult {
  const number = normalizeFourPxNumber(trackingNumber);
  if (!isRecord(payload) || payload.result !== 1 || !Array.isArray(payload.data)) throw new SchemaError('4PX');
  const matches = payload.data.filter((item) => isRecord(item) && clean(item.queryCode, 64).toUpperCase() === number);
  if (matches.length !== 1 || !isRecord(matches[0])) throw new SchemaError('4PX', '4PX returned a different or ambiguous shipment');
  const item = matches[0];
  if (item.status === 7 && item.serverCode === null && item.shipperCode === null && item.tracks === null) throw new NotFoundError('4PX');
  if (item.mutiPackage === true) throw new IndeterminateError('4PX', '4PX returned a multi-package order requiring separate parcel history');
  if (!Array.isArray(item.tracks) || item.tracks.length === 0) throw new IndeterminateError('4PX', '4PX returned no parcel scans');
  if (item.tracks.length > 500) throw new SchemaError('4PX', '4PX returned excessive tracking history');
  const events: CarrierEvent[] = [];
  const desk: CarrierEvent[] = [];
  const seen = new Set<string>();
  let pickupPoint: { name: string; at: number } | undefined;
  let signer: { name: string; at: number } | undefined;
  const facility = facilityZone(item.tracks);
  const stamped = stampedZone(item.tracks, facility);
  const copies = utcCopies(item.tracks);
  const country = clean(item.ctEndCode, 8).toUpperCase();
  // Result normalization keeps only the package number of a USPS routing barcode.
  const deliveryNumber = clean(item.serverCode, 64).toUpperCase();
  // Asked by the partner's number, the feed still names its own.
  const own = clean(item.shipperCode, 64).toUpperCase();
  const partner = partnerOf(item.channelContact) ?? numberOwner(number, deliveryNumber, clean(item.ctStartCode, 8).toUpperCase());
  // The scans listed before Singapore Post's despatch abroad, newest first, are the destination post's.
  const abroad = throughSingapore(partner, [number, deliveryNumber], country)
    ? item.tracks.findIndex((raw) => isRecord(raw) && SINGAPORE_DESPATCH.test(clean(raw.tkDesc, 1000))) : -1;
  for (const [index, raw] of item.tracks.entries()) {
    if (!isRecord(raw)) throw new SchemaError('4PX');
    const wording = clean(raw.tkDesc, 1000);
    if (!wording) throw new SchemaError('4PX', '4PX returned an empty scan');
    if (copies.has(twin(clean(raw.tkDateStr, 64), raw))) continue;
    const shop = shopRecord(wording);
    if (shop) {
      if (shop.point) pickupPoint ??= { name: shop.point, at: events.length };
      continue;
    }
    const point = clean(SIGNED_BY_POINT.exec(wording)?.[1], 120);
    const signedBy = clean(SIGNER.exec(wording)?.[1], 160);
    if (point) pickupPoint ??= { name: point, at: events.length };
    else if (signedBy) signer ??= { name: signedBy, at: events.length };
    const description = clean(wording.replace(SIGNER, '').replace(QUALIFIER, ''), 500);
    if (!description) throw new SchemaError('4PX', '4PX returned an empty scan');
    if (INTERNAL_ONLY.test(description)) continue;
    const location = clean(raw.tkLocation, 200).replace(DOUBLED_POSTCODE, '$1$2');
    const code = clean(raw.tkCode, 64);
    const stampedMilestone = Boolean(stamped) && clean(raw.tkTimezone, 64) === stamped
      && (code.startsWith('FPX_') || (!code && FLIGHT_ROW.test(description)))
      && clean(raw.tkDateStr, 64).endsWith(':00');
    const facilityClock = TRANSMITTED.test(description) || (code === WAITING_AT_ORIGIN && !LABEL.test(description)) || (code === BACK_FROM_ABROAD && !clean(raw.tkTimezone, 64))
      || stampedMilestone;
    // Under a zone that is not theirs, these rows keep their wall clock: the shared result reads it on the clock of the
    // facility the item left, or of the country it reached.
    const wallAlone = !location && ((country === 'US' && USPS_BETWEEN_SITES.test(description))
      || (index < abroad && PARTNER_ROW.test(code) && clean(raw.tkTimezone, 64) === SINGAPORE_LABEL));
    const time = wallAlone ? eventTime({ ...raw, tkTimezone: '' }) : laPosteTransport(raw, description, country)
      ?? (facility && stampedMilestone ? saudiMilestone(raw, facility, country, location) : undefined) ?? eventTime(PRE_ADVICE_WORDING.test(description) ? { ...raw, tkTimezone: `UTC${PRE_ADVICE_ZONE}` }
      : facility && facilityClock ? { ...raw, tkTimezone: facility }
      : laPosteTransitCopy(raw, description, country) || ASENDIA.test(location) ? { ...raw, tkTimezone: 'UTC' } : raw);
    const key = JSON.stringify([time, description, location, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    const classified = point && DELIVERED.has(code) ? AT_POINT : fourPxStatus(code, description);
    (!code && DESK_ROW.test(description) ? desk : events).push({ ...time, description, location, ...(code ? { provider_code: code } : {}),
      ...(classified ? { stage: classified.stage, stage_source: classified.source } : {}) });
  }
  const scans = releasedLast(collectedByPartner(onOwnWinterClock(events.length ? events : desk, country)));
  readImileStationReturns(scans);
  readAgentAfterRelease(scans, (scan) => scan.provider_code === AGENT_RECEIPT, (scan) => scan.provider_code === RELEASED);
  const handedBack = readCourierBack(scans);
  const latest = scans[0];
  if (!latest) throw new IndeterminateError('4PX', '4PX returned no parcel scans');
  // A pickup by the next partner, the agent's receipt after the release, or iMile's parcel back at its station with no
  // attempt before.
  const classified = latest.stage === 'in_transit' && [PICKED_UP, AGENT_RECEIPT, 'FPX_O_RR'].includes(latest.provider_code ?? '')
    ? { status: 'in_transit' as const, stage: 'in_transit' as const, source: 'carrier_map' }
    : DELIVERED.has(latest.provider_code ?? '') && latest.stage === AT_POINT.stage ? AT_POINT
    : handedBack ? fourPxStatus(HANDED_BACK)
    : fourPxStatus(latest.provider_code ?? '', latest.description);
  // A note, or a partner's record of the data written late, leaves the parcel where the scan before it put it.
  const stands = scans.find((scan) => scan.stage && scan.stage !== 'registered' && scan.stage !== 'pending')?.stage;
  const signedBy = stands === 'delivered' && signer && !scans.slice(0, signer.at).some((scan) => WENT_ON.has(scan.stage ?? '')) ? signer.name : '';
  const point = pickupPoint && (stands === 'ready_for_pickup' || stands === 'delivered') && waitsAt(scans, pickupPoint.at) ? pickupPoint.name : '';
  return {
    status: classified?.status ?? 'unknown',
    ...(classified ? { current_stage: classified.stage, current_stage_source: classified.source } : {}),
    last_status_text: latest.description,
    last_update: latest.time ?? null,
    ...(classified?.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    // The number of the courier that carries a parcel back to the sender is no delivery's: its history would end delivered.
    ...(partner && !handedBack ? { delivery_carrier: partner } : {}),
    ...(signedBy ? { signed_by: signedBy } : {}),
    ...(point ? { pickup_point: point } : {}),
    // The courier a partner in China names on the round; the round of a parcel that went back is its sender's.
    ...(scans.some(({ stage }) => stage === 'returned') ? {} : roundCourierFields(scans)),
    ...(own !== number && /^4PX\d{13}CN$/.test(own) ? { canonical_tracking_number: own } : {}),
    ...(!handedBack && deliveryNumber !== number && /^[A-Z0-9]{4,40}$/.test(deliveryNumber) ? { delivery_tracking_number: deliveryNumber } : {}),
    events: scans.slice(0, 100),
  };
}

export class FourPxTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeFourPxNumber(raw);
    const budgetMs = context.budgetMs ?? 15_000;
    if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new TypeError('4PX timeout must be positive');
    context.signal?.throwIfAborted();
    try {
      const { bytes } = await fetchBounded(ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) },
        body: JSON.stringify({ queryCodes: [number], language: 'en-us', translateLanguage: '' }),
      }, {
        provider: '4PX', timeoutMs: Math.max(1, Math.floor(budgetMs)), maxBytes: 1_000_000,
        fetcher: (input, init) => (this.options.fetcher ?? fetch)(input, { ...init,
          signal: AbortSignal.any([...(context.signal ? [context.signal] : []), ...(init?.signal ? [init.signal] : [])]) }),
      });
      context.signal?.throwIfAborted();
      return parse(parseJsonBytes(bytes, '4PX'), number);
    } catch (error) {
      if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) throw new TransportError('4PX', '4PX tracking endpoint is unavailable', { cause: error });
      throw error;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new FourPxTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  const lookup = (number: string, context: TrackingContext = {}) => runSteps({ carrier: 'four-px', budgetMs: context.budgetMs ?? 15_000,
    signal: context.signal, recorder: environment.recorder }, [{ id: 'direct', run: ({ signal, remainingMs }) => tracker.fetch(number, { signal, budgetMs: remainingMs }) }]);
  return { id: 'four-px', recordsSteps: true, steps: ['direct'], track: async (input, context) => {
    // A number of another shape is refused before the lookup starts.
    normalizeFourPxNumber(input.number);
    return lookup(input.number, context);
  },
    recognize: (number, context) => recognizeFromLookup(() => lookup(number, context), () => accepted(() => normalizeFourPxNumber(number))) };
};
