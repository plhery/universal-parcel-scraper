import { DateTime, FixedOffsetZone } from 'luxon';
import { countryCode, countryTimeZone, isoTime } from '../../core/time/index.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';
import { DHL_PAKET_ROW, DHL_PAKET_ZONE } from '../dhl/paket-rows.js';

/**
 * Landmark Global's page writes every scan's clock in US Central time, wherever the scan was, and
 * HuaHan relays its rows so: its record of the sender's data before HuaHan's receipt in China, then
 * everything after the hand-off, its depot scans and its copies of bpost's and the destination
 * post's scans. Read so, they fell at the instants bpost and Posta Romana gave the same steps,
 * which a destination's clock put seven or eight hours earlier.
 */
const LANDMARK_ZONE = 'America/Chicago';
/** Landmark Global's own wordings, which tell its relay apart. */
const LANDMARK_OWN = new Set(['shipment data uploaded', 'incoming scan at facility', 'outgoing scan at facility']);
/** Its record of the sender's data and its processing, relayed without a code before the hand-off. */
const LANDMARK_MANIFEST = new Set(['shipment data uploaded', 'processed']);
/**
 * The wall clock of Posta Romana's arrival of a parcel from abroad in a Landmark relay, `local` being the relay's clock.
 * Landmark takes the post's digits for UTC before it writes them in Central time, where its other rows are at the post's
 * instants: read as those, the arrival came two hours after Posta Romana's own. Null for any other row.
 */
export function landmarkRomanianArrival(description: string, local: string, destination: string | null): string | null {
  if (destination !== 'RO' || description.trim().toLowerCase() !== 'arrival from abroad') return null;
  const read = isoTime(local, LANDMARK_ZONE);
  return read ? DateTime.fromMillis(read.timestamp, { zone: 'utc' }).toFormat("yyyy-MM-dd'T'HH:mm:ss") : null;
}
/** The hand-off to the carrier delivering the parcel: code JY, or its wording in a copy without codes. */
const HANDED_OVER = /^has been given to local carrier$/i;

/** A row of HuaHan's history: its wording, and its code when the copy keeps one. */
export interface HuahanRow { description: string; code?: string }

/** Whether a history holds Landmark Global's own words, which HuaHan relays on Landmark's clock. */
export const huahanLandmarkRelay = (rows: readonly HuahanRow[]): boolean =>
  rows.some((row) => LANDMARK_OWN.has(row.description.trim().toLowerCase()));

/** Whether a row of a Landmark relay is its record of the sender's data or its processing, which names Landmark's office. */
export const landmarkManifest = (row: HuahanRow): boolean => !row.code && LANDMARK_MANIFEST.has(row.description.trim().toLowerCase());

/**
 * The clock of each row of a HuaHan history, newest first, that relays the carrier delivering the
 * parcel: the rows after the hand-off, on Landmark Global's clock for its relay, else on the
 * destination's when that country keeps one; and Landmark's record of the sender's data. Null for
 * HuaHan's own rows, which keep their wall clocks, and for those no clock places.
 */
export function huahanRelayZones(rows: readonly HuahanRow[], destination: string | null): (string | null)[] {
  const landmark = huahanLandmarkRelay(rows);
  const handedOver = rows.findIndex((row) => (row.code ? row.code === 'JY' : HANDED_OVER.test(row.description.trim())));
  const zone = landmark ? LANDMARK_ZONE : handedOver > 0 && destination ? countryTimeZone(destination) : null;
  return rows.map((row, index) => (zone && (index < handedOver || (landmark && landmarkManifest(row))) ? zone : null));
}

// HuaHan's own rows are in China, or name no place.
const HOME = new Set(['CN', 'HK', 'MO']);

/** Beijing's clock, which HuaHan writes its rows in China on. */
export const HUAHAN_ZONE = 'Asia/Shanghai';

/**
 * HuaHan's record of the flight's arrival (`LD`, "Arrived at destination airport") is on Beijing's clock, wherever the
 * airport. Read so, its departure scan in China came eleven to fifteen hours before it, a direct flight to Europe or
 * North America; read on the airport's clock, the flight took the zones' difference longer. The start of the import
 * clearance it records next is on the airport's clock, four hours after that arrival to the second. The same words
 * with a full stop, from a partner on the US line, keep the airport's clock.
 */
export const huahanBeijingArrival = (description: string): boolean => description.trim().toLowerCase() === 'arrived at destination airport';

/**
 * The clock of a scan abroad that HuaHan relays from the carrier delivering the parcel, at that
 * facility's wall clock, as HuaHan's own page gives it and the line's own feed dates it to the
 * second. The zone of the town or state its place names, or of the country when that keeps one
 * clock; null keeps its wall clock in a country of several. Undefined for HuaHan's own rows: in
 * China, with no place, with one the gazetteer does not find, or its arrival at the destination
 * airport, which it writes on Beijing's clock (`huahanBeijingArrival`).
 */
export function huahanAbroadZone(location: string, destination: string | null, description = ''): string | null | undefined {
  if (!location.trim() || huahanBeijingArrival(description)) return undefined;
  const bound = countryCode(destination);
  const found = locatePlace(location, { countries: bound ? [bound] : [] });
  if (!found || HOME.has(found.country)) return undefined;
  return found.precision === 'country' && !found.region ? countryTimeZone(found.country) : placeTimeZone(found);
}

/** How long after the flight's arrival HuaHan writes the start of the import clearance. */
const CLEARANCE_STARTS_MS = 4 * 3_600_000;
// The clocks of the airports it flies to in a country of several.
const AIRPORT_ZONES: Readonly<Record<string, readonly string[]>> = { US: ['America/New_York', 'America/Chicago', 'America/Los_Angeles'],
  CA: ['America/Toronto', 'America/Vancouver'] };

/**
 * The start of the import clearance (`QG`, "Import Customs clearance started"), which HuaHan's system writes four hours after
 * the flight's `arrival` (`LD`) to the second: that instant, at the offset its digits show, and the zone of `country`, the
 * airport's, that keeps that offset, which tells New York's clock from Chicago's. Null for any other row.
 */
export function huahanClearanceStart(description: string, local: string, arrival: string | undefined, country: string | null): { time: string; zone?: string } | null {
  if (!arrival || description.trim().toLowerCase() !== 'import customs clearance started') return null;
  const at = (isoTime(arrival, HUAHAN_ZONE)?.timestamp ?? Number.NaN) + CLEARANCE_STARTS_MS;
  const minutes = (Date.parse(`${local}Z`) - at) / 60_000;
  if (!Number.isInteger(minutes / 60) || Math.abs(minutes) > 12 * 60) return null;
  const zones = country ? AIRPORT_ZONES[country] ?? [countryTimeZone(country)] : [];
  const zone = zones.find((name) => name && DateTime.fromMillis(at, { zone: name }).offset === minutes);
  const time = DateTime.fromMillis(at, { zone: zone ?? FixedOffsetZone.instance(minutes) }).toISO({ suppressMilliseconds: true })!;
  return { time, ...(zone ? { zone } : {}) };
}

const MONTH = '(January|February|March|April|May|June|July|August|September|October|November|December)';
// USPS's sentence for a scan, with the facility's clock after the day ("… on December 4, 2026 at 11:48 am.") or before it
// ("Your item was delivered in or at the mailbox at 3:08 pm on December 5, 2026 in …").
const STATED = new RegExp(String.raw`\bon ${MONTH} (\d{1,2}),? (\d{4}),? at (\d{1,2}):(\d{2}) ?([ap])\.?m\.?`, 'i');
const STATED_FIRST = new RegExp(String.raw`\bat (\d{1,2}):(\d{2}) ?([ap])\.?m\.? on ${MONTH} (\d{1,2}),? (\d{4})`, 'i');

/**
 * The facility's wall clock a relayed scan's wording states, as USPS's sentences do. HuaHan relays
 * such a row on Beijing's clock, not the facility's, under 17TRACK's +08:00: so read on the
 * facility's clock, USPS's arrival in Ohio at 11:48 came thirteen hours late. Null without one.
 */
export function huahanStatedWall(description: string): string | null {
  const after = STATED.exec(description);
  const before = after ? null : STATED_FIRST.exec(description);
  if (!after && !before) return null;
  const [month, day, year, hour, minute, half] = after ? after.slice(1) : [before![4], before![5], before![6], before![1], before![2], before![3]];
  const local = DateTime.fromFormat(`${month} ${day} ${year} ${hour}:${minute} ${half!.toUpperCase()}M`, 'MMMM d yyyy h:mm a', { locale: 'en-US', zone: 'utc' });
  return local.isValid ? local.toFormat("yyyy-MM-dd'T'HH:mm:ss") : null;
}

// USPS's own labels, before the sentence some carry after an arrow: its facilities, its delivering office, its round and
// its delivery with the place ("Delivered, In/At Mailbox").
const USPS_LABEL = /^(?:(?:arrived at|departed|accepted at) usps (?:regional |origin |destination )?facility|arrived at post office|out for delivery|delivered, )/i;

/** Whether a HuaHan history relays USPS's own feed: one of its labels names USPS. */
export const huahanUspsFeed = (descriptions: readonly string[]): boolean =>
  descriptions.some((description) => /\busps\b/i.test(description) && USPS_LABEL.test(description.trim()));

/**
 * Whether a row of a history relaying USPS's feed is USPS's own, bare or with its sentence. HuaHan relays
 * those rows on Beijing's clock, at USPS's instant under 17TRACK's +08:00, as their sentences show: a bare
 * departure came at its sentence's instant, which the facility's clock put thirteen hours late.
 */
export const huahanUspsRow = (description: string): boolean => USPS_LABEL.test(description.trim());

/**
 * A partner's row HuaHan relays at the partner's own clock, before the hand-off too, where the scans
 * around it would lend it the Chinese warehouse's. CTT Express's notice of the parcel coming keeps
 * Madrid's, on parcels bound for Portugal too: read so, each notice fell minutes after HuaHan's arrival
 * scan in China, in winter too, where the clock CNE and JS Express relay CTT Express's statuses on
 * (`cttExpressRelayZone`) put it an hour before. DHL Paket's rows keep Germany's: read on Beijing time,
 * they came seven hours before DHL's own rows of the same steps.
 */
const CTT_NOTICE = 'pendiente de recepción en ctt express';
/**
 * The delivering post's record of the sender's data, relayed before the hand-off with no place, at the minute the post
 * gives on its own clock: Canada Post's on Ottawa's, Poczta Polska's on Poland's and DAO's on Denmark's, where Beijing's put
 * them thirteen and seven hours early.
 */
const POST_NOTICES: Readonly<Record<string, string>> = {
  'electronic information submitted by shipper': 'America/Toronto',
  'electronic item data received': 'Europe/Warsaw',
  'forsendelse er oprettet, afventer registrering': 'Europe/Copenhagen',
};
/**
 * Evri's rows on the line to Britain, relayed without their apostrophes, keep Britain's clock: its notice that it expects
 * the parcel, its gateway's acceptance and its collection. Read on Beijing time, the gateway's acceptance and the
 * collection came eight hours before Evri's own rows of the same steps, which state their offset.
 */
const EVRI_ROW = /^(?:we[’']?re expecting your parcel to arrive with us soon\b|parcel accepted by evri gateway$|we[’']?ve collected your parcel$)/i;
/** GOFO's label, relayed before the hand-off with no place, on GOFO's own clock: Beijing's put it sixteen hours early. */
const GOFO_LABEL = 'shipping label created';
export const huahanPartnerZone = (description: string, location = ''): string | null =>
  description.toLowerCase() === CTT_NOTICE ? 'Europe/Madrid' : DHL_PAKET_ROW.test(description) ? DHL_PAKET_ZONE
    : EVRI_ROW.test(description.trim()) ? 'Europe/London'
      : !location && description.trim().toLowerCase() === GOFO_LABEL ? 'America/Los_Angeles' : POST_NOTICES[description.trim().toLowerCase()] ?? null;

/** USPS's notices that it has the sender's data and awaits the item, which USPS dates by the day alone and HuaHan relays at midnight: that day. */
export const huahanDayAlone = (description: string, local: string): string =>
  /^pre-shipment(?: info sent to usps\b|, usps awaiting item$)/i.test(description) && local.endsWith('T00:00:00') ? local.slice(0, 10) : local;
