import { DateTime } from 'luxon';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { comparablePlace } from '../../core/result/repeats.js';
import { windowEstimate } from '../../core/result/window.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';
import { USPS_FACILITY_KIND, uspsScanZone } from '../usps/clock.js';
import { isUspsMissingMail } from '../usps/status.js';
import type { HualeiRow, HualeiZoneClock } from './hualei.js';
import { namesUsps } from './text.js';

// The rows a tracker of the Hualei platform copies from USPS. USPS gives each scan on its facility's wall clock. Some of
// the platform's writes keep that clock as it is, others put it on Beijing time from the zone they take for the facility,
// which is not always its own.

// The tracker's echo of a row after it: "Accepted at USPS Facility(中文:Accepted at USPS Facility)".
const ECHO = /\(中文:.*\)$/s;
/** Whether the tracker echoes a row after it. */
export const isEchoedRow = (wording: string | undefined): boolean => ECHO.test(wording ?? '');

// USPS's move between two facilities, listed without a place or at "US" alone: by itself, or as the sentence after the
// status USPS gives the parcel's schedule ("In Transit, Arriving On Time -> … currently in transit to the next facility.").
const BETWEEN_FACILITIES = /^in transit to next facility\b|^in transit\b.* -> your (?:item|package)\b.*\bin transit to the next facility\b/is;

// A USPS facility, which its scans mostly name with its state, and some without it: "SOUTH HOUSTON PROCESSING CENTER".
const FACILITY = new RegExp(String.raw`\s${USPS_FACILITY_KIND}$`);

// The zone some writes take for every facility, and the one others take for all of a state that keeps two clocks.
const EASTERN = 'America/New_York';
const CENTRAL = 'America/Chicago';
const TAKEN_FOR_CENTRAL = /[\s,](FL|IN)\b/;
const centralState = (place: string | undefined): string | undefined => TAKEN_FOR_CENTRAL.exec(place ?? '')?.[1];
// A clock to the minute, as USPS gives it: the platform's own writes can add seconds.
const TO_THE_MINUTE_CLOCK = /\d{2}:\d{2}:00(?:[+-]\d{2}:\d{2}|Z)?$/;

// The facility's wall clock in USPS's sentence for a scan: "… on March 7, 2026 at 5:58 am", "… at 4:31 pm on March 7, 2026".
const DAY = '([A-Z][a-z]+ \\d{1,2}, \\d{4})';
const HOUR = '(\\d{1,2}:\\d{2} [ap]m)';
const STATED = [new RegExp(` -> .*? on ${DAY} at ${HOUR}\\b`, 's'), new RegExp(` -> .*? at (?<hour>${HOUR.slice(1, -1)}) on (?<day>${DAY.slice(1, -1)})\\b`, 's')];
const TO_THE_MINUTE = "yyyy-LL-dd'T'HH:mm";
const minute = (time: string, zone: string): string => DateTime.fromISO(time, { setZone: true }).setZone(zone).toFormat(TO_THE_MINUTE);

/** A row's status, without the sentence USPS adds after an arrow, normalized. */
const statusOf = (wording: string): string => normalizeStatusWording(wording.split(' -> ')[0]!);

/** The wall clock USPS's sentence states for its scan, to the minute; undefined for a row without one. */
function statedMinute(wording: string): string | undefined {
  const found = STATED.map((pattern) => pattern.exec(wording)).find(Boolean);
  if (!found) return undefined;
  const [day, hour] = found.groups ? [found.groups.day, found.groups.hour] : [found[1], found[2]];
  const stated = DateTime.fromFormat(`${day} ${hour}`, 'MMMM d, yyyy h:mm a', { locale: 'en-US' });
  return stated.isValid ? stated.toFormat(TO_THE_MINUTE) : undefined;
}

// Where USPS and GOFO say they left a parcel, in the words they always use: "Delivered, In/At Mailbox", "Delivered,
// Door/Yard." A town after the comma ("Delivered, Example Town") is no such spot.
const LEFT_AT = new RegExp(String.raw`^Delivered(?:,| by) (In/At Mailbox|Mailbox|Front Door/Porch|Porch|Door/Yard|Parcel Locker|PO Box|Mail Room`
  + String.raw`|Front Desk/Reception(?:/Mail Room)?|Garage(?:[ /or]+Other [A-Za-z/ ]+? at Address)?|Left with Individual|To Agent)(?=\s*(?:[.\-]|, PIN:|$))`, 'i');

// SpeedX names the place after a label: "Delivered. Position: Lobby". "Meet customer" is the recipient in person.
const SPEEDX_LEFT_AT = /^Delivered\. Position: (?!Meet customer)([^.:]{2,60}?)\.?$/i;

/** Where the courier left a delivered parcel, as a row copied from USPS, GOFO or SpeedX says it, or nothing. */
export const hualeiLeftAt = (wording: string | undefined): string => (LEFT_AT.exec(wording ?? '') ?? SPEEDX_LEFT_AT.exec(wording ?? ''))?.[1] ?? '';

const PROMISED = /^out for delivery, expected delivery (?:by|between (\d{1,2}:\d{2}) ?([ap]m) and (\d{1,2}:\d{2}) ?([ap]m))\b/i;

/**
 * The delivery USPS promises as it sends the parcel out, on that scan's own day: "Expected Delivery Between 1:15pm and
 * 4:15pm" as a slot, "Expected Delivery by 9:00pm" as the day. A row on the platform's clock alone can stand on another day.
 */
export function hualeiRoundEstimate(event: CarrierEvent | undefined): string | null {
  const promised = event?.stage === 'out_for_delivery' ? PROMISED.exec(event.description ?? '') : null;
  const day = (event?.local_time ?? (event?.time_zone ? event.time : undefined))?.slice(0, 10);
  if (!promised || !day) return null;
  const at = (clock: string | undefined, half: string | undefined) => {
    const read = clock ? DateTime.fromFormat(`${day} ${clock} ${half}`, 'yyyy-LL-dd h:mm a', { locale: 'en-US' }) : undefined;
    return read?.isValid ? read.toFormat('yyyy-LL-dd HH:mm') : day;
  };
  return windowEstimate(at(promised[1], promised[2]), at(promised[3], promised[4])).expected_delivery;
}

// A place without the country the tracker can add to it: "SAMPLE CITY NY DISTRIBUTION CENTER, US", "US".
const ZIP = /\b\d{5}(?:-\d{4})?$/;
const withoutCountry = (place: string | undefined): string => (place ?? '').trim().replace(/(?:^|,\s*)US$/, '');

/**
 * The clock of a USPS scan whose digits the platform wrote unread, as `unread` tells such rows: its place's zone, where a
 * facility is named without its state that of its town, and for a move between two facilities, or a town of a name several
 * states have, that of the facility's scan before it, or else after it. Null for another row, and on a record that never
 * names USPS, whose words other carriers share.
 */
export function hualeiUspsWallClock(row: HualeiRow, rows: readonly HualeiRow[], unread: (row: HualeiRow) => boolean): HualeiZoneClock | null {
  if (!unread(row) || !rows.some(({ content }) => namesUsps(content))) return null;
  const at = (place: string): HualeiZoneClock | null => {
    const zone = place && uspsScanZone(place);
    return zone ? { zone, basis: 'carrier' } : null;
  };
  const place = withoutCountry(row.location);
  const named = at(place);
  if (named || !(place ? namesUsps(row.content) && FACILITY.test(place) : BETWEEN_FACILITIES.test(row.content.trim()))) return named;
  const town = place ? locatePlace(place, { countries: ['US'], carriers: ['usps'] }) : null;
  const zone = town?.country === 'US' && town.precision === 'city' ? placeTimeZone(town) : null;
  if (zone) return { zone, basis: 'place' };
  const placed = rows.filter((other) => unread(other) && at(withoutCountry(other.location))).sort((left, right) => (left.clock < right.clock ? -1 : 1));
  const beside = placed.filter((other) => other.clock <= row.clock).at(-1) ?? placed[0];
  return beside ? at(withoutCountry(beside.location)) : null;
}

/**
 * The clock of a USPS scan the platform wrote on Beijing time from another zone than its facility's, null for another
 * row: Eastern time, which some of its writes take for every facility, or Central time, which others take for those in
 * Florida and Indiana. The sentence USPS gives a scan states the facility's own wall clock, and so tells for each row of
 * that scan, whichever write gave it, and for the other rows of its own write at that facility, and in all of Florida or
 * Indiana, unless that write reads another sentence there right: one write can list a scan twice, once from each zone. The
 * rows a write gives to the second beside them are read right.
 */
export function hualeiUspsMisreadClock(row: HualeiRow, rows: readonly HualeiRow[]): HualeiZoneClock | null {
  const place = row.location.trim();
  const zone = row.written && !isEchoedRow(row.content) && TO_THE_MINUTE_CLOCK.test(row.clock.trim()) ? uspsScanZone(place) : null;
  if (!zone) return null;
  // The zone the platform took for the facility as it wrote a row, by the wall clock USPS states for that row's scan: null
  // for the facility's own, undefined when the row is of another scan.
  const taken = ({ clock }: HualeiRow, stated: string | undefined): string | null | undefined => {
    const platform = `${clock.trim().replace(' ', 'T')}+08:00`;
    if (!stated) return undefined;
    return minute(platform, zone) === stated ? null : [EASTERN, CENTRAL].find((other) => minute(platform, other) === stated);
  };
  const stating = rows.filter(({ content }) => !isEchoedRow(content) && statedMinute(content));
  const scan = stating.filter(({ content, location }) => location.trim() === place && statusOf(content) === statusOf(row.content));
  const own = [row, ...scan].map(({ content }) => taken(row, statedMinute(content))).find((as) => as !== undefined);
  const beside = stating.filter(({ location, written }) => written === row.written && (location.trim() === place
    || (centralState(place) !== undefined && centralState(location) === centralState(place) && uspsScanZone(location.trim()) === zone)))
    .map((other) => taken(other, statedMinute(other.content))).filter((as) => as !== undefined);
  const as = own === undefined && !beside.includes(null) ? beside[0] : own;
  return as ? { zone, basis: 'carrier', misread: { zone, as } } : null;
}

/**
 * The result with each USPS scan once. The tracker can list a scan for each time the platform wrote it: on Beijing time,
 * again on the facility's clock, to the minute or the second, with USPS's sentence or as its status alone. Of two rows of
 * one scan at one minute the platform's own on Beijing time stays, or else the one to the minute, or else the one with the
 * sentence. A row whose instant shows, on Eastern time, the wall clock that a row of that status at that place, written at
 * another time, shows on the place's zone is a copy whose write took Eastern time for every facility, and goes; so does a
 * row in Florida or Indiana that shows on Central time the wall clock of a row known to be on the facility's. Of two such
 * rows of one write the copy goes only where USPS's sentence on another scan told that this write took a wrong zone.
 * USPS's request to look for the parcel, which has no place, is kept once as its scans are.
 */
export function withoutHualeiUspsCopies(result: CarrierResult): CarrierResult {
  const events = result.events ?? [];
  if (!events.some(({ description }) => namesUsps(description))) return result;
  const scans = events.map((event, index) => {
    const [place, wording] = [withoutCountry(event.location), (event.description ?? '').replace(ECHO, '').trim()];
    const zone = place ? uspsScanZone(place) : null;
    const between = !place && BETWEEN_FACILITIES.test(wording);
    const status = statusOf(wording);
    if (!event.time || !(zone || between || (!place && isUspsMissingMail(status)))) return null;
    const rank = [isEchoedRow(event.description), !TO_THE_MINUTE_CLOCK.test(event.time), !wording.includes(' -> ')].map(Number).join('');
    const [zip = ''] = ZIP.exec(place) ?? [];
    return { event, index, zone, between, rank, time: event.time, zip, town: comparablePlace(place.replace(ZIP, '')), status };
  });
  type Scan = NonNullable<(typeof scans)[number]>;
  const same = (scan: Scan, other: Scan) => other !== scan && other.town === scan.town && (!scan.zip || !other.zip || other.zip === scan.zip)
    && (other.status === scan.status || (other.between && scan.between));
  // The writes of which a sentence told that they took a wrong zone for a facility.
  const wrong = new Set(scans.flatMap((scan) => (scan?.event.time_zone && !isEchoedRow(scan.event.description) ? scan.event.written_at ?? [] : [])));
  const misread = (scan: Scan, other: Scan, zone: string) => !scan.event.time_zone
    && (other.event.written_at !== scan.event.written_at || wrong.has(scan.event.written_at ?? ''))
    && [EASTERN, ...(other.event.time_zone && centralState(scan.event.location) ? [CENTRAL] : [])].some((as) => as !== zone
      && minute(scan.time, as) === minute(other.time, zone));
  const copy = (scan: Scan | null | undefined) => Boolean(scan && scans.some((other) => other && same(scan, other)
    && (minute(scan.time, 'UTC') === minute(other.time, 'UTC') ? other.rank < scan.rank || (other.rank === scan.rank && other.index < scan.index)
      : scan.zone && misread(scan, other, scan.zone))));
  const kept: CarrierEvent[] = events.filter((_, index) => !copy(scans[index]));
  return kept.length === events.length ? result : { ...result, ...(kept[0]?.time ? { last_update: kept[0].time } : {}), events: kept };
}
