/**
 * Instants for the scans a carrier gives on a wall clock in no stated zone
 * (`local_time`). The zone is deduced, so it can be wrong; the scan keeps its
 * wall clock and says how its zone was chosen.
 */
import { DateTime, IANAZone } from 'luxon';
import { CARRIER_DEFINITIONS } from '../core/catalog/definitions.js';
import { CLOCK_SKEW_MS } from '../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../core/result/index.js';
import { EXPLICIT_OFFSET_PATTERN, firstOccurrence } from '../core/time/index.js';
import hubs from './hubs.json' with { type: 'json' };
import { airportTimeZone, placesForEvents, placeTimeZone, type EventPlace } from './index.js';
import { nameKey } from './names.mjs';
import { carrierCountryClock, glsGatewayZone, hasSeveralClocks, keepsZone, mainZone } from './zones.js';

/**
 * How a deduced zone was chosen: the scan's own place; the place of a scan
 * on the leg the parcel was on; the parcel's destination, where the carrier
 * delivers or the parcel has landed; the carrier's home clock.
 */
export type ZoneBasis = 'place' | 'neighbour' | 'destination' | 'carrier';
type Zoned = { zone: string; basis: ZoneBasis };

const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
// Scans that record the parcel rather than handle it.
const PAPERWORK = new Set(['registered', 'pending']);
// Scans that end a round out for delivery: the parcel handed over, tried or left at a pickup point.
const ROUND_ENDS = new Set(['delivered', 'failed_attempt', 'ready_for_pickup']);

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
// The clocks the hub list gives a carrier's own site of which only the country is known, by carrier and name.
const COUNTRY_SITE_ZONES: ReadonlyMap<string, string> = new Map(hubs.flatMap(({ carriers = [], names, zone }) =>
  zone ? carriers.flatMap((carrier) => names.map((name) => [`${carrier} ${nameKey(name)}`, zone] as const)) : []));
const countrySiteZone = (carrier: string, location: string): string | undefined => COUNTRY_SITE_ZONES.get(`${carrier} ${nameKey(location)}`);
// Wording that says the parcel came off a crossing: it landed, reached its destination or an import office, or arrived
// in the country or, as An Post says of a parcel it sent, abroad. Not a forecast, nor the country of origin, nor a
// flight that took off and awaits its arrival (HuaHan's "航班，待抵达。—The flight has taken off and is awaiting arrival",
// written in China). Yanwen's line, as Shouwu relays it, names the port first ("Port of destination - Arrival") and
// has the parcel picked up there ("Pick up by local carrier at destination port"). A scan in the country of
// destination is past it ("CANADA, The item has been processed in the country of destination", as Hualei's lines write
// it), and in Russian one of or in it, as Kazpost's "Прибыло в учреждение обмена страны назначения—Arrived at the
// destination country's office of exchange", or one that arrived in it; not one sent to it ("Отправлено в страну
// назначения") or on the way to its border. In Spanish it arrived in it, as MailAmericas' "Arribado a país destino", or
// is in transit to it ("Tránsito a país destino"), and only the first has landed.
const LANDED = /\b(?:landed|landing|import(?:ed)?|inward)\b|\bflight\b.*\barriv|\barriv(?:e|ed|es|al)\b.*\b(?:destination|clearance port|discharge port|in country)\b|\bdestination\b.*\barriv(?:e|ed|es|al)\b|\barrived abroad\b|\bat (?:the )?destination (?:port|airport)\b|\bin (?:the )?(?:country of destination|destination country)\b|到达境外|寄达|寄達|目的地|目的国|目的國|进口|進口|落地|(?:в стране|страны) назначения|(?:прибыл|привез|поступил)\S*\s+в страну назначения|\barribad[oa] al? pa[ií]s (?:de )?destino\b/i;
const NOT_LANDED = /\b(?:estimated|expected|scheduled|planned|eta|will arrive|origin|export)\b|\bawait(?:s|ing)?(?: the| its)? arrival\b|\b(?:taken|took|takes) off\b|预计|預計|出口|始发|待抵达|起飞|на пути/i;
const landed = (event: CarrierEvent): boolean => {
  const description = text(event.description);
  return LANDED.test(description) && !NOT_LANDED.test(description);
};
// An export's clearance done, or the parcel sent off to the destination country, after which a customs
// scan is the importing country's, as Evri's "In customs" and "Customs cleared" after its "Export Customs
// Clearance Complete", or FedEx International Connect's "CUSTOMS CLEARED" after its "DEPARTED TO DESTINATION COUNTRY".
const EXPORT_CLEARED = /\bexport\b.*\b(?:complete|completed|cleared)\b|\bdeparted to (?:the )?destination country\b/i;
const CUSTOMS = /\bcustoms\b/i;
// China Post's landing and airline departure (飞机进港, 航空公司启运) in the English the lines that copy them show. A landing
// another departure follows is a stop on the way, on China's clock as its flights are.
const PLANE_LANDED = /^plane has landed\b/i;
const AIRLINE_DEPARTURE = /^airline departure\b/i;
/** Whether a landing is a stop before the arrival abroad, given the scans after it, oldest first. */
function stopover(event: CarrierEvent, since: readonly CarrierEvent[]): boolean {
  if (!PLANE_LANDED.test(text(event.description))) return false;
  const next = since.find((other) => AIRLINE_DEPARTURE.test(text(other.description)) || (landed(other) && !PLANE_LANDED.test(text(other.description))));
  return AIRLINE_DEPARTURE.test(text(next?.description));
}
/** Whether each scan, oldest first, says the parcel came off a crossing: a landing but for a stop, or customs after the export's clearance. */
function crossings(scans: readonly CarrierEvent[]): boolean[] {
  let exported = false;
  return scans.map((event, at) => {
    const description = text(event.description);
    const crossed = (landed(event) && !stopover(event, scans.slice(at + 1))) || (exported && CUSTOMS.test(description) && !NOT_LANDED.test(description));
    exported ||= EXPORT_CLEARED.test(description);
    return crossed;
  });
}

function instant(value: unknown): number | null {
  const raw = text(value);
  if (!EXPLICIT_OFFSET_PATTERN.test(raw)) return null;
  const parsed = DateTime.fromISO(raw, { setZone: true });
  return parsed.isValid ? parsed.toMillis() : null;
}

// How far ahead of a scan its platform's writing of it can come with the scan still on its place's clock: USPS gives some that way.
const WRITTEN_AHEAD_MS = 2 * 60 * 60_000;

/** A scan with a time of day on its wall clock alone. */
const walled = (event: CarrierEvent): boolean => !text(event.time) && WALL_CLOCK.test(text(event.local_time));

type Definition = { countries?: readonly string[]; timezone?: string };
const definition = (carrier: string): Definition | undefined => (CARRIER_DEFINITIONS as Record<string, Definition | undefined>)[carrier];

/**
 * The carrier's home clock: the zone its result declares, else its catalog
 * zone, or with UTC there, its first country's. A host can start a scan the
 * carrier dates by its day alone at midnight there. Null for a carrier the
 * catalog places nowhere.
 */
export function carrierHomeZone(carrier: string, result: Pick<CarrierResult, 'timezone'> = {}): string | null {
  const declared = text(result.timezone);
  if (declared && IANAZone.isValidZone(declared)) return declared;
  const { timezone, countries = [] } = definition(carrier) ?? {};
  if (timezone && timezone !== 'UTC' && IANAZone.isValidZone(timezone)) return timezone;
  return countries[0] ? mainZone(countries[0]) : null;
}

/**
 * The clock of a country of several, named alone: the carrier's home clock where the country keeps
 * it (GLS US's Pacific time in the US), else the one most of its people live on.
 */
function countryClock(country: string, home: string | null): Zoned | null {
  const zone = mainZone(country);
  if (ownCountryClock(country, home, zone)) return { zone: home!, basis: 'carrier' };
  return zone ? { zone, basis: 'destination' } : null;
}

/** Whether a carrier's home clock is one of a country's several, other than the one most of its people live on. */
function ownCountryClock(country: string, home: string | null, main = mainZone(country)): boolean {
  return Boolean(home) && home !== main && hasSeveralClocks(country) && keepsZone(country, home!);
}

/** The destination's clock, when the carrier delivers there itself. */
function destinationZone(carrier: string, country: string, home: string | null): Zoned | null {
  return country && (definition(carrier)?.countries ?? []).includes(country) ? countryClock(country, home) : null;
}

/**
 * Dates each scan that has a wall clock and no instant. The zone comes
 * from the scan's place, read with the scans around it, or an airport its
 * code alone names; a scan its carrier dated from its place lends that zone as one the places give does; a scan filed away from the parcel takes the clock of the
 * office that filed it and lends it to no other, and a registration in a country
 * where the carrier does not work lends its clock to no scan that handles the
 * parcel; else from the leg the parcel was on: the last scan before
 * it with a zone of its own, or, once a scan since says the parcel landed or
 * reached its destination, or is a customs scan after the export's clearance, the next one after, else the destination's clock unless
 * the last one is on a clock the destination keeps; out for delivery, the next one after once there is one; or with none before, the next
 * one unless the parcel lands on the way there or, from another country, in it; else from the destination, if the carrier
 * delivers there; else from the carrier's home clock. A place that names only
 * a country with several zones, and none of its states, borrows the zone of a
 * town in that country the same way. The zone of a scan does not depend on
 * the scans that follow its leg, but for a landing that another departure shows to be a stop on the way. The scan keeps `local_time` and gains
 * `time`, `time_zone` and `time_zone_basis`. `last_update_local` gives a
 * missing `last_update` the same way. Scans dated by their day alone and
 * offset-less `time` values are left as they are. A scan its zone would date
 * hours after its platform wrote it down (`written_at`) is on the carrier's home clock,
 * when that dates it before, with the others that zone dates after they were written. With `readAt`, the time of
 * the read, a zone that would date a scan more than a few minutes after it is
 * not the scan's clock, and the scan keeps its wall clock alone.
 */
export function dateLocalClocks(carrier: string, result: CarrierResult, readAt?: number): CarrierResult {
  const events = result.events ?? [];
  const latestLocal = text(result.last_update_local);
  const latestMissing = instant(result.last_update) === null && WALL_CLOCK.test(latestLocal);
  if (!events.some(walled) && !latestMissing) return result;
  // Places read the scans oldest first. Carriers list them one way or the other.
  const clock = (event: CarrierEvent) => instant(event.time) ?? (Date.parse(`${text(event.local_time)}Z`) || null);
  const dated = events.map(clock).filter((value): value is number => value !== null);
  const newestFirst = dated.length > 1 && dated[0]! > dated[dated.length - 1]!;
  const order = events.map((_, index) => newestFirst ? events.length - 1 - index : index);
  const scans = order.map((index) => events[index]!);
  const locations = scans.map((event) => text(event.location) || null);
  const reading = {
    destinationCountry: text(result.destination_country).toUpperCase() || null,
    carriers: [carrier],
    points: scans.map((event) => event.point),
    times: scans.map((event) => instant(event.time) === null ? null : text(event.time)),
  };
  const places = placesForEvents(locations, { ...reading, stages: scans.map((event) => text(event.stage) || null) });
  // A scan filed where the parcel was not, such as a registration by the office that delivers it, has
  // no place on the parcel's way, but it is on the clock of the office that filed it.
  const filed = places.some((place, at) => !place && locations[at]) ? placesForEvents(locations, reading) : places;
  // A place's own zone: its town's or state's, or its country's where that keeps one.
  const zoneOf = (place: EventPlace) => place.precision === 'city' || place.region || !hasSeveralClocks(place.country)
    ? placeTimeZone(place) : null;
  // The zone a carrier read from the scan's place itself, as Techlink does for a SwiftX site the gazetteer has no town for.
  const stated = (event: CarrierEvent) => text(event.time_zone_basis) === 'place' && instant(event.time) !== null
    && IANAZone.isValidZone(text(event.time_zone)) ? text(event.time_zone) : null;
  // A scan's own zone: the one its carrier read from its place, which dates it already, else its place's, or an airport's
  // its code alone names. Read apart from its carrier, GOFO's hub in Vernon, California, was Vernon in British Columbia.
  // GLS's gateway abroad is on GLS's clock, not its town's, and iMile's centre in Manaus on Brasília's.
  const gateways = scans.map((event, at) => glsGatewayZone(text(event.location)) ?? carrierCountryClock(carrier, places[at]?.country ?? ''));
  // "APO" alone is a military post office, as `locatePlace` reads it: Apartadó's airport only on a parcel of Colombia's.
  const colombian = [reading.destinationCountry, ...(definition(carrier)?.countries ?? []), ...places.map((place) => place?.country)].includes('CO');
  const airportZone = (location: string) => location === 'APO' && !colombian ? null : airportTimeZone(location);
  const own = places.map((place, at) => gateways[at] ?? stated(scans[at]!) ?? countrySiteZone(carrier, text(scans[at]!.location))
    ?? (place ? zoneOf(place) : airportZone(text(scans[at]!.location))));
  // A registration in a country where the carrier does not work, the parcel's destination when it is known, is the
  // carrier that delivers there recording the parcel ahead of it, as DHL's record of the sender's data that lines from
  // China copy before the parcel leaves: that office's clock, which the paperwork it files beside it shares (UPS's note
  // minutes after its label), but no scan that handles the parcel, nor paperwork such a scan separates from it, as the
  // line's own label after its pickup. One in another country, such as Asendia's in Hong Kong for a parcel to
  // Switzerland, is where the parcel starts.
  const serves = definition(carrier)?.countries ?? [];
  const paperwork = (at: number) => PAPERWORK.has(text(scans[at]!.stage));
  const handles = (at: number) => Boolean(text(scans[at]!.stage)) && !paperwork(at);
  const beside = (at: number, other: number) => paperwork(at)
    && !scans.slice(Math.min(at, other) + 1, Math.max(at, other)).some((_, step) => handles(Math.min(at, other) + 1 + step));
  const ahead = places.map((place, at) => Boolean(place && serves.length > 0 && !serves.includes(place.country)
    && (!reading.destinationCountry || place.country === reading.destinationCountry)
    && text(scans[at]!.stage) === 'registered'));
  // A label or notice filed ahead of the first scan that handles the parcel, placed by a country of several clocks alone where the
  // carrier works, is on a clock of that country: UPS's label at "United States" before its pickup in Hong Kong. A line's record
  // of an order bound for a country it does not work in ("SPAIN" at one from China) is on the line's own.
  const works = (country: string) => !serves.length || serves.includes(country);
  const named = places.map((place, at) => place ?? (filed[at] && works(filed[at].country) && paperwork(at)
    && !scans.slice(0, at).some((_, other) => handles(other)) ? filed[at] : null));
  const neighbour = (zone: string | null | undefined): Zoned | null => zone ? { zone, basis: 'neighbour' } : null;
  const crossed = crossings(scans);
  const home = carrierHomeZone(carrier, result);
  const country = reading.destinationCountry;
  // Landed with no zoned scan since: the last zoned scan's clock if the destination keeps it,
  // else the destination's own, not the clock of the country the parcel left.
  const arrival = (zone: string | null): Zoned | null => {
    const landing = country && !(zone && keepsZone(country, zone)) ? mainZone(country) : null;
    return landing ? { zone: landing, basis: 'destination' } : neighbour(zone);
  };
  // The zone of the leg the parcel was on: the last scan before with a zone of its own,
  // or once a scan since says the parcel landed (`crossed`), the next one after, else what `landing`
  // makes of the last one. With none before, the next one, unless the parcel lands on the way there or, from abroad, in it.
  const leg = (at: number, fits: (place: EventPlace | null, other: number) => boolean,
    landing: (zone: string | null) => Zoned | null = neighbour): Zoned | null => {
    const lent = (other: number) => (ahead[other] && !beside(at, other) ? null : own[other]) ?? null;
    const zoned = (other: number) => lent(other) && fits(places[other] ?? null, other);
    let before = at - 1;
    while (before >= 0 && !zoned(before)) before -= 1;
    let after = at + 1;
    while (after < scans.length && !zoned(after)) after += 1;
    // Out for delivery, the parcel is where the next scan with a zone delivers it or tries to, not
    // where the leg began: COPE's "Articles loaded for delivery" hours before its delivery in Perth,
    // nine days after the pickup in Melbourne. A next one that ends no round, such as the return leg's
    // a week later, leaves it on the leg's clock.
    if (text(scans[at]!.stage) === 'out_for_delivery' && after < scans.length
      && ROUND_ENDS.has(text(scans[after]!.stage))) return neighbour(lent(after));
    if (crossed.slice(before + 1, at + 1).includes(true)) return neighbour(lent(after)) ?? landing(lent(before));
    if (lent(before)) return neighbour(lent(before));
    // A next one that lands is on the far side of the crossing, unless it arrives in the country the scan is in, or in the
    // carrier's own: "Arrived at USPS Regional Destination Facility" in Los Angeles after a scan placed "US".
    const arrives = places[after]?.country;
    const domestic = named[at] ? named[at].country === arrives : Boolean(arrives && home && keepsZone(arrives, home));
    return crossed.slice(at + 1, domestic ? after : after + 1).includes(true) ? null : neighbour(lent(after));
  };
  const destination = destinationZone(carrier, country ?? '', home);
  const zoneAt = (at: number): Zoned | null => {
    const place = named[at];
    if (own[at]) return { zone: own[at], basis: gateways[at] ? 'carrier' : 'place' };
    // It lends that clock to no other scan.
    const office = !places[at] && filed[at] ? zoneOf(filed[at]) : null;
    if (office) return { zone: office, basis: 'place' };
    if (place) {
      const town = leg(at, (other, step) => other?.country === place.country && !gateways[step]);
      if (town) return town;
      // A country of several clocks named alone, with no state: the carrier's own clock there, if it keeps one.
      if (!place.region && ownCountryClock(place.country, home)) return { zone: home!, basis: 'carrier' };
      const zone = placeTimeZone(place);
      if (zone) return { zone, basis: 'place' };
    }
    const borrowed = leg(at, () => true, arrival);
    if (borrowed) return borrowed;
    if (destination) return destination;
    return home ? { zone: home, basis: 'carrier' } : null;
  };
  const zones = new Map<CarrierEvent, Zoned>();
  scans.forEach((event, at) => {
    if (!walled(event)) return;
    const zone = zoneAt(at);
    if (zone) zones.set(event, zone);
  });
  // A platform writes a scan down after it happened (`written_at`). One its zone would date well after that is on the
  // carrier's own clock, when that one fits: a forwarder's landing in New York written two hours after it on Beijing's clock.
  // USPS gives some scans up to two hours ahead, so less than that alone moves none; beside such a scan, the others its zone
  // dates after they were written are on the carrier's clock with it.
  const later = (event: CarrierEvent, zone: string, ms: number): boolean => {
    const written = instant(event.written_at);
    return written !== null && firstOccurrence(DateTime.fromISO(text(event.local_time), { zone })).toMillis() > written + ms;
  };
  if (home) {
    const misread = new Set([...zones].filter(([event, { zone }]) => later(event, zone, WRITTEN_AHEAD_MS) && !later(event, home, WRITTEN_AHEAD_MS))
      .map(([, { zone }]) => zone));
    for (const [event, { zone }] of zones) {
      if (misread.has(zone) && later(event, zone, CLOCK_SKEW_MS) && !later(event, home, WRITTEN_AHEAD_MS)) zones.set(event, { zone: home, basis: 'carrier' });
    }
  }
  const at = (local: string, zone: string) => {
    const time = firstOccurrence(DateTime.fromISO(local, { zone }));
    return readAt !== undefined && time.toMillis() > readAt + CLOCK_SKEW_MS ? null : time.toISO({ suppressMilliseconds: true });
  };
  const dates = events.map((event) => {
    const zone = zones.get(event);
    const time = zone && at(text(event.local_time), zone.zone);
    return zone && time ? { ...event, time, time_zone: zone.zone, time_zone_basis: zone.basis } : event;
  });
  // The scan showing the newest clock, else the newest scan dated here (`zones` runs oldest first).
  const shown = events.find((event) => text(event.local_time) === latestLocal);
  const latestZone = !latestMissing ? undefined
    : (shown && zones.get(shown)) ?? [...zones.values()].at(-1) ?? (home ? { zone: home, basis: 'carrier' as const } : undefined);
  const latest = latestZone && at(latestLocal, latestZone.zone);
  return { ...result, ...(result.events ? { events: dates } : {}), ...(latest ? { last_update: latest } : {}) };
}
