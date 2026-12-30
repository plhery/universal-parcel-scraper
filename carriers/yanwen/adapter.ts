
import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { brandCarrierIds, carrierIdFromName, carrierIdFromPartner, carrierIdsFromPartnerSite, isAmbiguousBrandName, isKnownCarrierName } from '../../core/catalog/hints.js';
import { isFreightwaysGlobalLabel } from '../../core/detection/freightwaysGlobal.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { uspsPackageIdentifier } from '../../core/detection/usps.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import { sinceLastMove } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { classifyWording, languageStageStatus } from '../../core/status/index.js';
import { readReturnLeg, returnLegStage } from '../../core/status/returnLeg.js';
import { countryTimeZone, isoTime } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';
import { hualeiLeftAt } from '../gzyl/usps-rows.js';
import { isEmileScan, relaysEmile } from '../js-express/clock.js';
import { PRE_ADVICE_WORDING, PRE_ADVICE_ZONE } from '../swiss-post/clock.js';
import { uspsPartnerZone } from '../usps/clock.js';
import { isYanwenPlaceholder } from './app.js';
import { yanwenTrackingUrl } from './number.js';
import { yanwenCategory, yanwenCodeOnly, yanwenNotice, yanwenSentBack, yanwenStatus, yanwenWording } from './status.js';

// The number Yanwen gives a parcel, on its label from the pickup on.
const OWN_NUMBER = /^[A-Z]{2}\d{9}YP$/;

export function normalizeYanwenNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (!/^[A-Z0-9]{8,40}$/.test(number)) throw new InvalidInputError('Yanwen', 'Yanwen requires an alphanumeric parcel reference');
  return number;
}

// Partner scans can carry the delivery postcode: a Canadian one before the
// town, a US ZIP after the state. The postcode is a part of its own, after the
// town. A partner's "Not Available" or bare "AA", a code no country holds, is
// no place, as are a code of one or two digits and the partner's own name.
const POSTCODE = /^(?:[A-Z]\d[A-Z] ?\d[A-Z]\d|\d{5}(?:-\d{4})?)$/i;
const placeParts = (location: string): string[] => location.split(',').map((part) => part.trim()).filter(Boolean);

function place(raw: string): string {
  if (isYanwenPlaceholder(raw)) return '';
  const parts = placeParts(raw).flatMap((part) => {
    const zip = /^([A-Z]{2}) (\d{5}(?:-\d{4})?)$/.exec(part);
    return zip ? [zip[1]!, zip[2]!] : [part];
  });
  if (!parts.some((part) => POSTCODE.test(part))) return raw.split(',').length === parts.length ? raw : parts.join(', ');
  // "Z9Z 9Z9, Example Town, ZZ": the town leads.
  if (parts.length > 1 && POSTCODE.test(parts[0]!)) parts.push(parts.shift()!);
  return parts.join(', ');
}

/** A scan's town and region, without the postcode one copy of a scan can give and the other leave out. */
const townOf = (location: string): string => placeParts(location).filter((part) => !POSTCODE.test(part)).join(', ');

/** The one carrier among these, other than Yanwen, whose detection offers the reference. */
function offering(carriers: string[], reference: string): string | undefined {
  const offered = detectCarrierMatch(reference).candidates as string[];
  const found = [...new Set(carriers)].filter((carrier) => carrier !== 'yanwen' && offered.includes(carrier));
  return found.length === 1 ? found[0] : undefined;
}

/**
 * The carrier the notes name whose own site they give, for a reference its detection does not offer:
 * Yanwen's own series for a partner, as Intelcom's, or a post's number a private carrier delivers under,
 * as Matkahuolto's. A name new to the catalog ("YTO") stands behind its site. None when the number is
 * another carrier's own: Yanwen names UniUni for JiaYou's.
 */
function stated(name: string, site: string, reference: string): string | undefined {
  const hosts = carrierIdsFromPartnerSite(site);
  if (!name || hosts.length !== 1 || hosts[0] === 'yanwen') return undefined;
  if (carrierIdFromName(name) ? carrierIdFromName(name) !== hosts[0] : isKnownCarrierName(name) || isAmbiguousBrandName(name)) return undefined;
  // An S10 number's letters name the post that issued it, not who delivers it.
  const detected = detectCarrierMatch(reference);
  return detected.confidence === 'high' && detected.carrier !== hosts[0] && !isValidS10TrackingNumber(reference) ? undefined : hosts[0];
}

/** The carrier a place starting with its name names ("iMile Köln DC Center"), from its longest run of one to three words. */
function placeCarrier(place: string): string | undefined {
  const words = place.split(/\s+/).filter(Boolean);
  for (let size = Math.min(3, words.length); size > 0; size--) {
    const carrier = carrierIdFromName(words.slice(0, size).join(' '));
    if (carrier) return carrier;
  }
  return undefined;
}

/**
 * The last-mile carrier the notes name. The catalog must know its name or
 * site, and that carrier's own detection must offer the reference, unless
 * name and site agree on it (`stated`): one brand's site can serve regional
 * networks outside the catalog carrier. A brand's bare name ("DHL", "J&T") or a site on a carrier's host names the
 * networks the reference then chooses among: Yanwen names itself beside YWE's
 * site for YWE's references. UPS hands a parcel to the U.S. Postal Service
 * under a USPS package number, as UPS's own tracker says. Without notes, a
 * partner's scans can name it by their place, and an import into New Zealand
 * under a courier's label there is Freightways Global's.
 */
function distributor(notes: string[], reference: string, places: string[], country: string): string | undefined {
  const field = (label: string) => notes.find((line) => line.startsWith(`${label}: `))?.slice(label.length + 2).trim() ?? '';
  const name = field('Distributor');
  const site = field('Distributor Website');
  if (!name && !site) {
    return offering(places.flatMap((place) => placeCarrier(place) ?? []), reference)
      ?? (country === 'NZ' && isFreightwaysGlobalLabel(reference) ? 'freightways-global' : undefined);
  }
  const carrier = carrierIdFromPartner(name, site && !/^[a-z][a-z0-9+.-]*:\/\//i.test(site) ? `https://${site}` : site);
  if (carrier === 'ups' && uspsPackageIdentifier(reference) === reference) return 'usps';
  const named = name ? carrierIdFromName(name) : undefined;
  return offering(carrier ? [carrier] : [], reference)
    ?? offering([...(named ? [named] : brandCarrierIds(name)), ...carrierIdsFromPartnerSite(site)], reference)
    ?? stated(name, site, reference);
}

function eventTime(day: string, raw: string): string {
  const match = /^(\d{2}:\d{2}:\d{2}) \[GMT([+-]\d{2})(?::(\d{2}))?\]$/.exec(raw);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !match) throw new SchemaError('Yanwen', 'Yanwen returned an invalid scan time');
  const parsed = DateTime.fromISO(`${day}T${match[1]}${match[2]}:${match[3] ?? '00'}`, { setZone: true });
  if (!parsed.isValid) throw new SchemaError('Yanwen', 'Yanwen returned an invalid scan time');
  return parsed.toISO({ suppressMilliseconds: true });
}

/**
 * Yanwen relays La Poste's scans of a parcel bound for France in its own
 * English on UTC's wall clock under France's offset, with no copy on the local
 * clock: its "Arrived at destination" at 13:34:37 [GMT+02] is La Poste's
 * 15:34:37+02:00. A relayed scan, placed and without an icon, under France's
 * offset at the instant its wall clock gives in UTC, is read that way and keeps
 * its offset. La Poste's own French sentences, relayed word for word, come on
 * the local clock, as its delivery under the icon does, and keep it.
 */
const LA_POSTE_SENTENCE = /^votre (?:colis|colissimo|envoi)\b/i;

function onFrenchUtcClock(event: CarrierEvent): CarrierEvent {
  const shown = DateTime.fromISO(event.time!, { setZone: true });
  if (!event.location || event.provider_code || !shown.offset || LA_POSTE_SENTENCE.test(event.description ?? '')) return event;
  const utc = DateTime.fromISO(shown.toISO({ includeOffset: false })!, { zone: 'utc' });
  if (utc.setZone('Europe/Paris').offset !== shown.offset) return event;
  return { ...event, time: utc.setZone(shown.zone).toISO({ suppressMilliseconds: true })! };
}

/**
 * Yanwen states the last mile's scans in a country on winter time one hour
 * ahead of that country's clock: Royal Mail's 01:48 UTC came as "01:48 [GMT+01]"
 * and Helthjem's 12:06+01:00 as "12:06 [GMT+02]", each an hour before the
 * last mile's own row of it. A placed scan after the batch's hand-over to the
 * local carrier (LH40), under an offset an hour ahead of the destination's,
 * keeps its wall clock on the destination's own. In a country with several
 * zones the scan's town gives that clock: Canada Post's Kitchener scans came as
 * "[GMT-04]" in December, an hour ahead of Canada Post's own rows of them.
 * Emile's scans keep Toronto's offset, which its feed states wherever the depot
 * is. Ecoscooting's hub near Madrid, on the way to Portugal, comes under
 * Lisbon's offset with the digits of Madrid's clock. A town the gazetteer does
 * not place there and a history without the hand-over stay as they come, but
 * for OCK's line to Canada, which Yanwen writes without one: its rows come
 * with the digits of OCK's own page, which are the town's clock, and those
 * that name no town, such as the landing in Toronto, are on Ontario's. YWE's
 * scans come at the instant YWE's own tracker gives them, under its offset: at
 * a town on Central time -05:00 in December is no hour ahead.
 */
function onDestinationClock(events: CarrierEvent[], country: string, lastMile: string): CarrierEvent[] {
  const zone = countryTimeZone(country);
  const handOvers = events.flatMap((event) => event.provider_code === 'LH40' && !event.location && event.time ? [DateTime.fromISO(event.time).toMillis()] : []);
  const ock = country === 'CA' && OCK_NUMBER.test(lastMile);
  if (!(handOvers.length || ock) || !/^[A-Z]{2}$/.test(country) || YWE_NUMBER.test(lastMile)) return events;
  const from = ock ? -Infinity : Math.min(...handOvers);
  const townZone = (location: string, land: string): string | null => {
    const place = locatePlace(location, { countries: [land] });
    return place?.precision === 'city' && place.country === land ? placeTimeZone(place) : null;
  };
  const emile = relaysEmile(events.map((event) => event.description ?? ''));
  return events.map((event) => {
    const unplaced = !event.location || event.location === country;
    if ((unplaced && !ock) || !event.time || (emile && isEmileScan(event.description ?? ''))) return event;
    const wall = DateTime.fromISO(event.time, { setZone: true });
    const onZone = (own: string | null, ahead: number) => {
      const local = own ? isoTime(wall.toISO({ includeOffset: false }), own) : undefined;
      return local && local.timestamp >= from && wall.offset === DateTime.fromISO(local.iso, { setZone: true }).offset + ahead ? local.iso : undefined;
    };
    const own = zone ?? (unplaced ? POST_CLOCKS[country]! : townZone(event.location!, country));
    const local = onZone(own, 60);
    if (local) return { ...event, time: local, ...(zone ? {} : { time_zone: own!, time_zone_basis: 'place' }) };
    const spanish = country === 'PT' && !townZone(event.location!, 'PT') ? townZone(event.location!, 'ES') : null;
    const there = onZone(spanish, -60);
    return there ? { ...event, time: there, time_zone: spanish!, time_zone_basis: 'place' } : event;
  });
}

// UPS's take-over from the batch and its departure from the hub it was handed over at.
const UPS_HUB_SCAN = /^(?:package processed|departed ups facility)$/i;

/**
 * UPS's first scans after the batch's hand-over on the hand-over's clock. Yanwen states every UPS scan without a place
 * at -05:00 with the digits of the facility's own clock, which USPS's rows of the same scans name: Fontana's or
 * Bensenville's. The first departure is from the hub of the hand-over; where the parcel is after it, no row says.
 */
function onUpsHubClock(events: CarrierEvent[]): CarrierEvent[] {
  const handOver = events.find((event) => event.provider_code === 'LH40' && !event.location)?.time;
  if (!handOver) return events;
  const { zone } = DateTime.fromISO(handOver, { setZone: true });
  const times = new Map(events.flatMap((event) => {
    if (event.location || !UPS_HUB_SCAN.test(event.description ?? '')) return [];
    const time = DateTime.fromISO(event.time!, { setZone: true }).setZone(zone, { keepLocalTime: true });
    return time >= DateTime.fromISO(handOver) ? [[event, time] as const] : [];
  }));
  const departure = Math.min(...[...times].flatMap(([event, time]) => /^departed/i.test(event.description ?? '') ? [time.toMillis()] : []));
  return events.map((event) => {
    const time = times.get(event);
    return time && time.toMillis() <= departure ? { ...event, time: time.toISO({ suppressMilliseconds: true })! } : event;
  });
}

// iMile's network in Australia dates every scan on Brisbane's clock, Melbourne's and Sydney's too: Yanwen states its scans
// with the place in 【】 at +10:00. In plain words the same digits come at +00:00, ten hours after China Post's relay of
// the same round. The hand-over to its courier tells the plain rows from another line's.
const IMILE_AU_ZONE = 'Australia/Brisbane';
const IMILE_AU_SITE = /\S (?:Center|Station)$/;
const IMILE_AU_HANDOVER = /^your package has been handed over to the courier supplier\b/i;

/** iMile's plain rows at its Australian sites, stated in UTC, on the clock its network keeps. */
function onImileAustraliaClock(events: CarrierEvent[], country: string): CarrierEvent[] {
  const plain = (event: CarrierEvent) => Boolean(event.time && IMILE_AU_SITE.test(event.location ?? '')
    && DateTime.fromISO(event.time, { setZone: true }).offset === 0);
  if (country !== 'AU' || !events.some((event) => plain(event) && IMILE_AU_HANDOVER.test(event.description ?? ''))) return events;
  return events.map((event) => plain(event)
    ? { ...event, time: DateTime.fromISO(event.time!, { setZone: true }).setZone(IMILE_AU_ZONE, { keepLocalTime: true }).toISO({ suppressMilliseconds: true })! }
    : event);
}

// Morning Global's steps, on the line on which it takes Yanwen's parcels from the hub in China to the recipient: up to the
// flight, then from the landing on.
const MORNING_GLOBAL_LINE = /^depart hub$/i;
const MORNING_GLOBAL_IN_CHINA = /^(?:order created|collection|arrive hub|depart hub|ready for departure|flight departure to destination)$/i;
const MORNING_GLOBAL_ABROAD = /^(?:arrive destination|customs clearance begins|customs cleared|handed over for delivery|out for delivery|delivered)$/i;

/**
 * Yanwen states all of Morning Global's steps, which come without a place, at the destination's offset, cut to whole
 * hours: "[GMT+05]" for Sri Lanka's +05:30. Their digits are the ones Morning Global's own page gives, on China's clock
 * and then on the destination's.
 */
function onMorningGlobalClock(events: CarrierEvent[], country: string): CarrierEvent[] {
  if (!events.some((event) => !event.location && MORNING_GLOBAL_LINE.test(event.description ?? ''))) return events;
  const abroad = countryTimeZone(country);
  return events.map((event) => {
    if (event.location || !event.time) return event;
    const zone = MORNING_GLOBAL_IN_CHINA.test(event.description ?? '') ? 'Asia/Shanghai' : MORNING_GLOBAL_ABROAD.test(event.description ?? '') ? abroad : null;
    return zone ? { ...event, time: isoTime(DateTime.fromISO(event.time, { setZone: true }).toISO({ includeOffset: false }), zone)?.iso ?? event.time } : event;
  });
}

// OCK's numbers, which its line to Canada gives as the last mile's, and YWE's in the United States.
const OCK_NUMBER = /^OCK\d{11}$/;
const YWE_NUMBER = /^YWE\d{14}$/;

// The delivering posts' own notices, which name no place: Canada Post's, DHL's and Swiss Post's. Each post's tracker
// gives the same notice at the same wall clock an hour behind the offset Yanwen states in winter, on Ottawa's clock for
// Canada Post's. So does Royal Mail's, of a parcel its sender has ready.
const POST_NOTICE = /^(?:electronic information submitted by shipper|expected delivery date updated|delivery may be delayed\b.*|the shipment is in transit to dhl|the shipment has been loaded onto the delivery vehicle|time at which your consignment was mailed|sender has despatched item)\.?$/i;
const POST_CLOCKS: Readonly<Record<string, string>> = { CA: 'America/Toronto' };
// Swiss Post's arrival, customs and sorting of a letter to Switzerland come the same way, in words other lines write too.
const SWISS_POST_SCAN = /^(?:arrival in destination country|completion of customs clearance process|sorting - forwarding)$/i;
// The close of the posting list Swiss Post's notice of a letter goes with, which Yanwen states at the notice's digits.
const POSTING_CLOSED = /^closure posting list$/i;

// PostNL's sentences about a parcel on its way through the Netherlands, wherever it is bound, which Yanwen states at
// +00:00 with the digits PostNL's own tracker gives on Amsterdam's clock. Not all of them name PostNL, so another one of
// the history has to.
const POSTNL_NOTICE = /^(?:(?:the item|consignment) .*\bpostnl\b.*|the item is ready for shipment|the freight handler .+|the shipment is handed over in bulk\b.*)$/i;

// USPS's row for the label Yanwen had made, seconds after Yanwen's own "shipping label created".
const USPS_LABEL = /^shipping label created, usps awaiting item$/i;

/** USPS's label row on the clock its mailer keeps, which the last mile's number names, not at the destination's offset. */
function onLabelClock(event: CarrierEvent, lastMile: string): CarrierEvent {
  const zone = USPS_LABEL.test(event.description ?? '') ? uspsPartnerZone(lastMile, event.description!, []) : null;
  return zone ? { ...event, time: DateTime.fromISO(event.time!, { setZone: true }).setZone(zone, { keepLocalTime: true }).toISO({ suppressMilliseconds: true })! } : event;
}

/**
 * Rows without a place on the clock the scans beside them came to: a row stated at the instant of a scan that
 * `onDestinationClock` read an hour later takes that scan's clock, as Canada Post's new delivery date beside the sorting it
 * follows, and a delivering post's own notice stated an hour ahead of its country's clock, or PostNL's stated at +00:00,
 * keeps its wall clock on that one. Swiss Post's notice of a letter soon handed over is on the sender's Beijing clock, as in
 * Swiss Post's own reply (see its clock.ts), and so is the close of its posting list.
 */
function noticesOnPostClock(events: CarrierEvent[], read: CarrierEvent[], country: string): CarrierEvent[] {
  const moved = new Map(read.flatMap((event, index) => event.time !== events[index]!.time ? [[events[index]!.time, event] as const] : []));
  const zone = POST_CLOCKS[country] ?? countryTimeZone(country);
  const postNl = events.some((event) => /\bpostnl\b/i.test(event.description ?? ''));
  const digits = (event: CarrierEvent) => DateTime.fromISO(event.time!, { setZone: true }).toISO({ includeOffset: false });
  const swissNotices = new Set(events.filter((event) => PRE_ADVICE_WORDING.test(event.description ?? '')).map(digits));
  return read.map((event) => {
    if (event.location || !event.time) return event;
    const beside = moved.get(event.time);
    if (beside) return { ...event, time: beside.time!, ...(beside.time_zone ? { time_zone: beside.time_zone, time_zone_basis: beside.time_zone_basis } : {}) };
    // A delivery under its icon that names no place, in a country of one clock: Swiss Post's "Delivered to the mailbox/letter box".
    const delivered = event.provider_code === 'LM40' && Boolean(countryTimeZone(country));
    if (event.provider_code && !delivered) return event;
    const wall = DateTime.fromISO(event.time, { setZone: true });
    const wallClock = wall.toISO({ includeOffset: false });
    if (postNl && !wall.offset && POSTNL_NOTICE.test(event.description ?? '')) return { ...event, time: isoTime(wallClock, 'Europe/Amsterdam')?.iso ?? event.time };
    if (PRE_ADVICE_WORDING.test(event.description ?? '') || (POSTING_CLOSED.test(event.description ?? '') && swissNotices.has(wallClock))) {
      return { ...event, time: isoTime(wallClock, PRE_ADVICE_ZONE)?.iso ?? event.time };
    }
    if (!zone || !(delivered || POST_NOTICE.test(event.description ?? '') || (country === 'CH' && SWISS_POST_SCAN.test(event.description ?? '')))) return event;
    const local = isoTime(wallClock, zone);
    return local && wall.offset === DateTime.fromISO(local.iso, { setZone: true }).offset + 60 ? { ...event, time: local.iso } : event;
  });
}

/**
 * Some partner histories come twice: on the local wall clock and on the UTC
 * wall clock under the same offset, which puts US scans hours late. A scan with
 * the same wording, icon and offset exactly that offset away, in the same place
 * or with one place missing, is the UTC copy: the local scan stays and keeps
 * the copy's place. A scan that could pair with more than one stays as it is.
 */
function withoutUtcCopies(events: CarrierEvent[]): CarrierEvent[] {
  const clocks = events.map((event) => DateTime.fromISO(event.time!, { setZone: true }));
  const pairs: Array<[local: number, copy: number]> = [];
  events.forEach((local, i) => events.forEach((copy, j) => {
    const { offset } = clocks[i]!;
    if (offset && clocks[j]!.offset === offset && clocks[j]!.toMillis() === clocks[i]!.toMillis() - offset * 60_000
      && copy.description === local.description && copy.provider_code === local.provider_code
      && (!copy.location || !local.location || townOf(copy.location) === townOf(local.location))) pairs.push([i, j]);
  }));
  const uses = new Map<number, number>();
  for (const index of pairs.flat()) uses.set(index, (uses.get(index) ?? 0) + 1);
  const unique = pairs.filter((pair) => pair.every((index) => uses.get(index) === 1));
  const copies = new Set(unique.map(([, copy]) => copy));
  const places = new Map(unique.map(([local, copy]) => [local, events[local]!.location || events[copy]!.location]));
  return events.flatMap((event, index) => copies.has(index) ? [] : [places.has(index) ? { ...event, location: places.get(index) } : event]);
}

// Canada Post's sorting scan, which it labels -05:00 at some depots in British Columbia, on that town's digits.
const CANADA_POST_SORTING = /^item processed$/i;
const SORTING_LABEL = 'UTC-5';
const PACIFIC_CANADA = 'America/Vancouver';

/**
 * Canada Post's scans of a parcel bound for Canada under Beijing's offset, which is Yanwen's reading of Canada Post's
 * own label. Most come twice, under the town's offset and an hour later under Beijing's: the later row with the same
 * wording and town is the copy and goes. A sorting scan in British Columbia that comes under Beijing's alone has the
 * -05:00 Canada Post labels some of them with, whose digits are the town's clock (carriers/canada-post/parser.ts), and is
 * read on it. Canada Post's notices, which have no row on the town's clock, stand an hour after the scan or the notice
 * they go with, take its time, and go where it says the same.
 */
function canadaPostOnTownClock(events: CarrierEvent[], country: string): CarrierEvent[] {
  if (country !== 'CA') return events;
  const clocks = events.map((event) => DateTime.fromISO(event.time!, { setZone: true }));
  const beijing = (index: number) => clocks[index]!.offset === 480;
  // The time of each scan and notice, by the instant an hour after the one Yanwen gives it.
  const hourAfter = new Map<number, string>();
  const read = events.map((event, index): CarrierEvent | null => {
    const at = clocks[index]!.toMillis();
    if (!beijing(index)) return event;
    const local = events.find((other, i) => !beijing(i) && clocks[i]!.toMillis() === at - 3_600_000
      && other.description === event.description && townOf(other.location ?? '') === townOf(event.location ?? ''));
    if (local) {
      hourAfter.set(at, local.time!);
      return null;
    }
    const sorted = CANADA_POST_SORTING.test(event.description ?? '') && event.location ? locatePlace(event.location, { countries: ['CA'] }) : null;
    if (sorted?.precision === 'city' && sorted.country === 'CA' && placeTimeZone(sorted) === PACIFIC_CANADA) {
      const time = isoTime(clocks[index]!.setZone(SORTING_LABEL).toISO({ includeOffset: false }), PACIFIC_CANADA)?.iso ?? event.time!;
      hourAfter.set(at + 3_600_000, time);
      return { ...event, time, time_zone: PACIFIC_CANADA, time_zone_basis: 'place' };
    }
    if (POST_NOTICE.test(event.description ?? '') && !hourAfter.has(at + 3_600_000)) hourAfter.set(at + 3_600_000, event.time!);
    return event;
  });
  return read.flatMap((event, index) => {
    if (!event) return [];
    const beside = beijing(index) && POST_NOTICE.test(event.description ?? '') ? hourAfter.get(clocks[index]!.toMillis()) : undefined;
    if (!beside) return [event];
    return events.some((other) => other.time === beside && other.description === event.description) ? [] : [{ ...event, time: beside }];
  });
}

// USPS's "In Transit to Next Facility" steps ("…, Arriving On Time") are dated by their day alone, and so is the arrival at
// Australia's cargo terminal; Yanwen relays one at midnight on the facility's offset.
const DAY_STEP = /^(?:in transit to next facility\b|vehicle arrives at the cargo terminal$)/i;

/** A relayed step dated by its day alone keeps that day, not a midnight nobody gave. */
function onDayAlone(event: CarrierEvent): CarrierEvent {
  if (!DAY_STEP.test(event.description ?? '') || typeof event.time !== 'string') return event;
  const shown = DateTime.fromISO(event.time, { setZone: true });
  if (shown.hour || shown.minute || shown.second || shown.millisecond) return event;
  const day: CarrierEvent = { ...event, local_time: shown.toISODate()! };
  delete day.time;
  return day;
}

// The airport terminal in China the parcel leaves from, between Yanwen's outbound scan and the export: "domestic" is China,
// which readers abroad take for their own country.
const HOME_TERMINAL = 'Arrived at domestic terminal station';

/** The scan at the terminal in China, which Yanwen gives no place, says the country. */
const atHomeTerminal = (event: CarrierEvent): CarrierEvent =>
  event.description === HOME_TERMINAL && !event.location ? { ...event, location: 'China' } : event;

/** A scan's stage, where the map leaves a partner's row to the shared rules as the consumer reads it. */
const reading = (event: CarrierEvent) => event.stage ?? classifyWording(event.description ?? '', 'pending').stage;

/**
 * Events newest first, with each notice on the stage of the staged scan before it and without a place. A partner's
 * arrival rows relayed at the second of a registration, before any scan took the parcel in, are that announcement:
 * bpost's for a parcel Yanwen picked up hours later and flew out days later.
 */
function withNotices(events: CarrierEvent[]): CarrierEvent[] {
  const read = [...events];
  const announced = new Set(read.flatMap((event) => reading(event) === 'registered' && event.time ? [Date.parse(event.time)] : []));
  let taken = false;
  for (let index = read.length - 1; index >= 0; index--) {
    const event = read[index]!;
    const announcing = !taken && reading(event) === 'in_transit' && event.time !== undefined && announced.has(Date.parse(event.time));
    // A scan of its country's code alone keeps its place, and the stage of the scan before it.
    if (yanwenCodeOnly(event.description ?? '')) {
      read[index] = { ...event, stage: read.slice(index + 1).find((older) => older.stage)?.stage ?? 'registered', stage_source: 'none' };
      continue;
    }
    if (!announcing && !yanwenNotice(event.description ?? '')) {
      taken ||= !['registered', 'pending'].includes(reading(event));
      continue;
    }
    const previous = read.slice(index + 1).find((event) => event.stage)?.stage ?? 'registered';
    read[index] = { ...read[index]!, location: '', stage: previous, stage_source: 'none' };
  }
  return read;
}

// GAASH's arrival at a pickup point, relayed with the point's name and address: "->Name:…,CityName:…,StreetName:…,HouseNumber:…,ZipCode:…,OpeningHours:…".
const GAASH_POINT = /->Name:(.*?),CityName:(.*?),StreetName:(.*?),HouseNumber:(.*?),ZipCode:(.*?)(?:,OpeningHours:|$)/i;
// A house number, which no town a scan happened in has: "Sample Street 1", "12 SAMPLE RD", unlike a postcode's digits.
const HOUSE_NUMBER = /(?<![\p{L}\d-])\d{1,3}\p{L}?(?![\p{L}\d-])/u;

/**
 * The shop, locker or post office a parcel waits at, or was collected from: the last-mile carrier's scan that kept
 * it there has the point's own name or address for a place, where another scan has a town. A point the parcel moved
 * on from is not it.
 */
function pickupPoint(events: CarrierEvent[]): string {
  const waiting = sinceLastMove(events).find((event) => reading(event) === 'ready_for_pickup' && !yanwenNotice(event.description ?? ''));
  const gaash = GAASH_POINT.exec(waiting?.description ?? '')?.slice(1).map((part) => part.trim());
  if (gaash) {
    const [name, city, street, house, postcode] = gaash;
    return [name, [street, house].filter(Boolean).join(' '), [postcode, city].filter(Boolean).join(' ')].filter(Boolean).join('\n');
  }
  const place = waiting?.location ?? '';
  return HOUSE_NUMBER.test(place) ? place : '';
}

export function parse(html: string, trackingNumber: string): CarrierResult {
  const number = normalizeYanwenNumber(trackingNumber);
  const $ = load(html);
  $('script, style, noscript').remove();
  const pages = $('.ny_cxjg > input[name="wcdhA"]');
  // The tracker answers a last-mile number with its parcel's page, which
  // names that number beside the parcel's own and in the parcel summary.
  const own = pages.length === 1 ? pages.attr('value') ?? '' : '';
  const named = own !== number && /^[A-Z0-9]{8,40}$/.test(own) && $('.ny_cxjg > input').filter((_, element) =>
    $(element).attr('name') === `wcdhB${own}` && $(element).attr('value') === number).length === 1;
  // Asked for a parcel Yanwen has renumbered, it answers with the one parcel under its new number, and nowhere with the old one.
  const renumbered = !named && own !== number && OWN_NUMBER.test(own) && OWN_NUMBER.test(number) && own.slice(0, 2) === number.slice(0, 2)
    && !html.includes(number);
  const parcel = named || renumbered ? own : number;
  const identities = pages.filter((_, element) => $(element).attr('value') === parcel);
  // Which check failed tells a page without any shipment from one naming another.
  if (identities.length !== 1) {
    throw new SchemaError('Yanwen', `Yanwen returned a different or ambiguous shipment (${pages.length} listed, ${identities.length} matching)`);
  }
  const resultBlocks = $('.cx_lb').filter((_, element) => clean($(element).find('.cx_bt_xx > h5').text()) === parcel);
  if (resultBlocks.length < 1 || resultBlocks.length > 2) {
    throw new SchemaError('Yanwen', `Yanwen returned a different or ambiguous shipment (${resultBlocks.length} result blocks for it)`);
  }
  const results: CarrierResult[] = [];
  for (const element of resultBlocks.toArray()) {
    const block = $(element);
    const timeline = block.find('.czhaodl');
    const summary = clean(block.find('.cx_bt_xx > p').text(), 200);
    if (parcel === number && timeline.length === 0 && summary === 'No information was found' && identities.attr('status') === '查询不到') {
      results.push({ missing: true });
      continue;
    }
    if (timeline.length !== 1) throw new IndeterminateError('Yanwen', 'Yanwen returned no parcel timeline');
    const scans = timeline.find('dl > dd');
    if (!scans.length || scans.length > 500) throw new SchemaError('Yanwen', 'Yanwen returned incomplete tracking history');
    const scanned: CarrierEvent[] = [];
    const seen = new Set<string>();
    for (const scan of scans.toArray()) {
      const row = $(scan);
      const day = clean(row.prevAll('dt').first().text(), 32);
      const time = eventTime(day, clean(row.find('.timePoint').text(), 64));
      const words = row.find('.cz_r h6');
      if (words.length < 1 || words.length > 2) throw new SchemaError('Yanwen');
      const description = yanwenWording(clean(words.last().text(), 500));
      if (!description) throw new SchemaError('Yanwen', 'Yanwen returned an empty scan');
      const named = words.length === 2 ? clean(words.first().text(), 200).replace(/^\[|\]$/g, '') : '';
      // A partner's remark can stand in the place too: "[ADDRESS AND POSTAL CODE DO NOT MATCH]" beside "DELIVERY EXCEPTION.ADDRESS AND …".
      const location = named && description.toLowerCase().endsWith(`.${named.toLowerCase()}`) ? '' : place(named);
      const code = /\/([A-Z]{2}\d{2})\.png$/.exec(row.find('.cz_c img').attr('src') ?? '')?.[1];
      const key = JSON.stringify([time, description, location]);
      if (seen.has(key)) continue;
      seen.add(key);
      const classified = yanwenStatus(description, code);
      scanned.push({ time, description, location, ...(code ? { provider_code: code } : {}), ...(classified ? { stage: classified.stage } : {}) });
    }
    const columns = block.children('.cx_top_nr').children('.colFlex');
    if (columns.length !== 5) throw new SchemaError('Yanwen', 'Yanwen returned an invalid parcel summary');
    columns.find('a').remove();
    const country = clean(columns.eq(3).text(), 8).toUpperCase();
    const local = onMorningGlobalClock(canadaPostOnTownClock(withoutUtcCopies(scanned), country), country);
    const lastMile = clean(columns.eq(1).text(), 64).toUpperCase();
    // Without a local copy beside them, La Poste's scans came on UTC's wall clock alone.
    const clocked = country !== 'FR' ? noticesOnPostClock(local, onDestinationClock(onImileAustraliaClock(onUpsHubClock(local), country), country, lastMile), country) : local.length === scanned.length ? local.map(onFrenchUtcClock) : local;
    // The page lists its rows by their digits, whatever their offsets: a Canadian evening under Beijing's morning.
    const ordered = clocked.map((event) => onLabelClock(event, lastMile)).sort((one, other) => Date.parse(other.time!) - Date.parse(one.time!));
    const events = withNotices(ordered.map(onDayAlone));
    // USPS sending the parcel back moves it on, and delivers it to the sender, with the words of the way out.
    const back = readReturnLeg(events, (event) => yanwenSentBack(event.description ?? ''));
    const latest = events[0]!;
    // A notice moves nothing: the newest scan before it gives the parcel's status.
    const heading = events.find((event) => !yanwenNotice(event.description ?? '') && !yanwenCodeOnly(event.description ?? '')) ?? latest;
    const read = yanwenStatus(heading.description!, heading.provider_code);
    const home = back && read?.stage ? returnLegStage(read.stage) : undefined;
    const scan = home ? { status: languageStageStatus(home), stage: home } : read;
    // The category gives the status when the newest scan's wording is new. A
    // delivery still needs a delivered scan; the category alone never makes one.
    const filed = yanwenCategory(identities.attr('status'));
    const category = filed?.status === 'delivered' && !events.some((event) => event.stage === 'delivered') ? undefined : filed;
    const status = scan?.status ?? category?.status ?? 'unknown';
    const stage = scan?.stage ?? category?.stage;
    const delivery = status === 'delivered' ? events.find((event) => event.stage === 'delivered') : undefined;
    if (named && lastMile !== number) throw new SchemaError('Yanwen', 'Yanwen returned a different or ambiguous shipment (another last-mile number)');
    const handoff = lastMile !== number && /^[A-Z0-9]{4,40}$/.test(lastMile) ? lastMile : '';
    const notes = block.find('.addNotes p').toArray().map((line) => clean($(line).text(), 300));
    const point = ['ready_for_pickup', 'delivered'].includes(stage ?? reading(heading)) ? pickupPoint(events) : '';
    const leftAt = hualeiLeftAt(delivery?.description);
    const partner = handoff ? distributor(notes, handoff, events.flatMap((event) => event.location || []), country) : undefined;
    results.push({ status, ...(stage ? { current_stage: stage } : {}),
      last_status_text: (yanwenCodeOnly(latest.description ?? '') ? heading : latest).description, last_update: latest.time ?? null,
      ...(typeof latest.local_time === 'string' ? { last_update_local: latest.local_time } : {}),
      ...(delivery ? { delivered_at: delivery.time } : {}), ...(parcel !== number ? { canonical_tracking_number: parcel } : {}),
      ...(handoff ? { delivery_tracking_number: handoff, ...(partner ? { delivery_carrier: partner } : {}) } : {}),
      ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}), ...(point ? { pickup_point: point } : {}),
      ...(leftAt ? { delivery_note: leftAt } : {}), events: events.slice(0, 100).map(atHomeTerminal) });
  }
  // The server renders desktop and mobile copies. Require them to agree so
  // responsive duplicates cannot silently hide a different result.
  if (results.some((result) => JSON.stringify(result) !== JSON.stringify(results[0]))) throw new SchemaError('Yanwen', 'Yanwen returned inconsistent parcel histories');
  if (results[0]!.missing) throw new NotFoundError('Yanwen');
  return results[0]!;
}

export class YanwenTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeYanwenNumber(raw);
    const budgetMs = context.budgetMs ?? 15_000;
    if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new TypeError('Yanwen timeout must be positive');
    context.signal?.throwIfAborted();
    try {
      const { bytes } = await fetchBounded(yanwenTrackingUrl(number), { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html', 'User-Agent': userAgentOf(this.options.userAgent) }, body: 'timeZone=1',
      }, { provider: 'Yanwen', timeoutMs: Math.max(1, Math.floor(budgetMs)), maxBytes: 1_000_000,
        fetcher: (input, init) => (this.options.fetcher ?? fetch)(input, { ...init,
          signal: AbortSignal.any([...(context.signal ? [context.signal] : []), ...(init?.signal ? [init.signal] : [])]) }),
      });
      context.signal?.throwIfAborted();
      return parse(decodeText(bytes), number);
    } catch (error) {
      if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) throw new TransportError('Yanwen', 'Yanwen tracking endpoint is unavailable', { cause: error });
      throw error;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YanwenTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return { id: 'yanwen', recordsSteps: true, steps: ['direct'], track: async (input, context = {}) => {
    // A number of another shape is refused before the lookup starts.
    normalizeYanwenNumber(input.number);
    return runSteps({ carrier: 'yanwen', budgetMs: context.budgetMs ?? 15_000, signal: context.signal, recorder: environment.recorder },
      [{ id: 'direct', run: ({ signal, remainingMs }) => tracker.fetch(input.number, { signal, budgetMs: remainingMs }) }]);
  }, recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeYanwenNumber(number))) };
};
