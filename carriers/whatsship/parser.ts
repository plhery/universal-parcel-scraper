import { DateTime } from 'luxon';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { USPS_ROUTING_BARCODE, uspsPackageIdentifier } from '../../core/detection/usps.js';
import { isWhatsShipReference } from '../../core/detection/whatsShip.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, trackingLanguageStage, type ClassifiedStatus, type Stage } from '../../core/status/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { movesNothing } from '../../core/result/unstaged.js';
import { normalizeStatusWording, statusGapNote } from '../../core/status/statusMap.js';
import { calendarDay, countryCode, explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';
import { GOFO_CLOCK_ZONE } from '../gofo/parser.js';
import { statusMap, whatsShipStatus } from './status.js';

export const PROVIDER = 'WhatsShip';
const CHINA = 'Asia/Shanghai';
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?$/;
const OFFSET = /^[+-](?:0\d|1[0-4]):[0-5]\d$/;
const SUPPORT = /\s+For Delivery Issues (?:&|and) Tracking Support, Contact GOFO at\b[\s\S]*$/i;

export function normalizeWhatsShipNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!isWhatsShipReference(number)) throw new InvalidInputError(PROVIDER, 'WhatsShip requires a WS order reference');
  return number;
}

function text(row: Record<string, unknown>, key: string, limit: number, required = false): string {
  const value = row[key];
  if (value === undefined || value === null) {
    if (!required) return '';
    throw new SchemaError(PROVIDER, 'WhatsShip returned an incomplete scan');
  }
  if (typeof value !== 'string' || value.length > limit) throw new SchemaError(PROVIDER, 'WhatsShip returned an invalid scan field');
  const result = clean(value, limit);
  if (required && !result) throw new SchemaError(PROVIDER, 'WhatsShip returned an incomplete scan');
  return result;
}

function offset(value: string): string {
  const result = value === 'UTC' || value === 'Z' ? 'Z' : value.replace(/^UTC/, '');
  if (result !== 'Z' && (!OFFSET.test(result) || (result.slice(1, 3) === '14' && result.slice(4) !== '00'))) {
    throw new SchemaError(PROVIDER, 'WhatsShip returned an invalid scan offset');
  }
  return result;
}

/** The scan code's step, or for a scan without one the step the map or its wording names; none for a notice the map leaves out. */
function scanStatus(code: string, description: string): (ClassifiedStatus & { source: 'carrier_map' | 'wording:language' }) | undefined {
  const mapped = whatsShipStatus(code || null, description);
  if (code || mapped) return mapped && { ...mapped, source: 'carrier_map' };
  if (statusGapNote(statusMap, null, normalizeStatusWording(description))) return undefined;
  const stage = trackingLanguageStage(description);
  return stage && { stage, status: languageStageStatus(stage), source: 'wording:language' };
}

/** Stages whose scan is made at or near the recipient's door; a scan with no stage is treated as one. */
const AT_THE_DOOR: ReadonlySet<string> = new Set(['out_for_delivery', 'failed_attempt', 'delivered']);

/** The numbered feed opens a scan with its site, the site's city and a third field, which can be empty: "[Site, City, ] …". */
const SITE_IN_WORDS = /^\[[^,\]]*,\s*([^,\]]*[^,\]\s])\s*,[^,\]]*\]/;

interface Scan {
  event: CarrierEvent;
  /** The place field of a scan at the door, which can be the recipient's address. */
  door: string;
  at: number;
  local: boolean;
  index: number;
}

function scan(row: Record<string, unknown>, index: number): Scan {
  // A partner feed's clock can come with a space between the day and the time ("2026-01-10 09:00:00").
  // Another writes its offset from UTC behind the clock, in bare hours ("2026-01-10 09:00:00 8", "… 11" in Australia).
  const raw = text(row, 'ProcessDate', 64, true).replace(' ', 'T')
    .replace(/ ([+-]?)(\d{1,2})$/, (_, sign: string, hours: string) => `${sign || '+'}${hours.padStart(2, '0')}:00`);
  const parts = CLOCK.exec(raw);
  if (!parts || !calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3]))) {
    throw new SchemaError(PROVIDER, 'WhatsShip returned an invalid scan clock');
  }
  const ownOffset = parts[4] ? offset(parts[4]) : '';
  const zone = text(row, 'ProcessTimezone', 16);
  const rowOffset = zone ? offset(zone) : '';
  const minutes = (value: string) => value === 'Z' ? 0 : (value[0] === '-' ? -1 : 1) * (Number(value.slice(1, 3)) * 60 + Number(value.slice(4)));
  if (ownOffset && rowOffset && minutes(ownOffset) !== minutes(rowOffset)) {
    throw new SchemaError(PROVIDER, 'WhatsShip returned conflicting scan offsets');
  }
  const parsed = ownOffset || rowOffset ? explicitOffsetTime(ownOffset ? raw : `${raw}${rowOffset}`) : null;
  if ((ownOffset || rowOffset) && !parsed) throw new SchemaError(PROVIDER, 'WhatsShip returned an invalid scan clock');
  // The feed WhatsShip relays for some partners' orders names no scan code; its wording names the step.
  const code = row.TrackNodeCode === undefined || row.TrackNodeCode === null ? '' : text(row, 'TrackNodeCode', 80, true);
  const description = text(row, 'ProcessContent', 2_000, true).replace(SUPPORT, '').trim().slice(0, 500);
  if (!description) throw new SchemaError(PROVIDER, 'WhatsShip returned a scan without milestone wording');
  const current = scanStatus(code, description);
  const place = [...new Set(['ProcessCity', 'ProcessProvince', 'ProcessCountry'].map(key => text(row, key, 120)).filter(Boolean))].join(', ');
  // The relayed feeds name a scan's place in one field; on a delivery it can be the recipient's address.
  const field = place || typeof row.ProcessLocation !== 'string' ? '' : clean(row.ProcessLocation, 120);
  const atTheDoor = AT_THE_DOOR.has(current?.stage ?? 'delivered');
  const door = atTheDoor ? field : '';
  const location = place || (atTheDoor ? '' : field || SITE_IN_WORDS.exec(description)?.[1] || '');
  return {
    event: { ...(parsed ? { time: parsed.iso } : { local_time: raw }), description, ...(code ? { provider_code: code } : {}),
      ...(location ? { location } : {}), ...(current ? { stage: current.stage, stage_source: current.source } : {}) },
    // A local clock is read in UTC here only to compare its digits with other local clocks.
    at: parsed?.timestamp ?? Date.parse(`${raw}Z`), local: !parsed, index, door,
  };
}

/** The place field of a scan at the door is a town, and kept, when a scan on the way names the same place. */
function withKnownDoors(scans: Scan[]): Scan[] {
  const named = new Set(scans.map(({ event }) => event.location?.toLowerCase()));
  for (const { event, door } of scans) if (door && named.has(door.toLowerCase())) event.location = door;
  return scans;
}

/** The nodes of the airport a parcel leaves from, up to the flight. */
const LEAVING: ReadonlySet<string> = new Set(['ARRIVE_ORIN_CUSTOMS', 'ARRIVE_CONFIRM_OC', 'EXPORT CUSTOMS COMPLETE', 'MAIN_LINE_DEPART']);
/** The nodes of the country the flight reaches. */
const LANDED: ReadonlySet<string> = new Set(['MAIN_LINE_ARRIVE', 'CUSTOMS_PROCESSING', 'CUSTOMS_COMPLETE', 'INBOUND_CCA', 'PICKUP_CARGO_TERMINAL']);
/** When a landing's node was made, by the clock of the place it names; null for one that names none. */
function landedAt({ event }: Scan): number | null {
  const place = LANDED.has(event.provider_code ?? '') ? locatePlace(event.location) : null;
  const zone = place && placeTimeZone(place);
  return zone ? isoTime(event.local_time!, zone)?.timestamp ?? null : null;
}

/**
 * A node of the airport the parcel left, dated on the clock it was made on: that of the last place before it outside the
 * landing's country, else China's. On its wall clock alone it would take the landing's clock from customs that began there
 * ahead of the take-off. A node that names its place is dated there. Scans newest first.
 */
function leavingClock(scans: Scan[], at: number, landing: number): Scan {
  const scan = scans[at]!;
  if (locatePlace(scan.event.location)) return scan;
  const reached = locatePlace(scans[landing]!.event.location)?.country;
  const zone = scans.slice(at).map(({ event }) => locatePlace(event.location))
    .map((place) => (place && place.country !== reached ? placeTimeZone(place) : null)).find(Boolean);
  const time = isoTime(scan.event.local_time!, zone ?? CHINA);
  return time ? { ...scan, event: { ...scan.event, time: time.iso, time_zone: zone ?? CHINA, time_zone_basis: zone ? 'neighbour' : 'carrier' } } : scan;
}

/**
 * On wall clocks alone, a landing in the United States comes before the export clearance and the take-off in Asia, whose
 * digits are most of a day ahead. The nodes of the airport the parcel left go before the oldest landing's node that was
 * made after them on its place's clock, dated on their own clock (`leavingClock`). A later flight, or a take-off after
 * customs began ahead of the landing, stays where its digits put it. Scans newest first.
 */
function flightBeforeLanding(scans: Scan[]): Scan[] {
  const landings = scans.map(landedAt);
  if (landings.every((at) => at === null)) return scans;
  const before = new Map<number, Scan[]>();
  const rest: [Scan, number][] = [];
  scans.forEach((scan, at) => {
    const left = LEAVING.has(scan.event.provider_code ?? '') ? isoTime(scan.event.local_time!, CHINA)?.timestamp : undefined;
    const landing = left === undefined ? undefined
      : landings.flatMap((landed, other) => (other > at && landed !== null && landed > left ? [other] : [])).at(-1);
    if (landing === undefined) rest.push([scan, at]);
    else before.set(landing, [...before.get(landing) ?? [], leavingClock(scans, at, landing)]);
  });
  return rest.flatMap(([scan, at]) => [scan, ...before.get(at) ?? []]);
}

/** The order data in the feed without node codes: WhatsShip's own row, which it files on China's clock without an offset. */
const ORDER_DATA = /^shipment information received\.?$/i;
/** When a scan was made, the order data dated in China; undefined for another scan without an offset. */
function madeAt({ event, at, local }: Scan): number | undefined {
  if (!local) return at;
  return !event.provider_code && ORDER_DATA.test(event.description ?? '') ? isoTime(event.local_time!, CHINA)?.timestamp : undefined;
}

/** Keep source order for ties; its observed list runs from oldest to newest. */
function newestFirst(scans: Scan[]): Scan[] {
  const direction = listsNewestFirst(scans.map(({ event }) => event));
  if (scans.every(({ local }) => local === scans[0]!.local)) {
    const sorted = scans.sort((left, right) => right.at - left.at || (direction === true ? left.index - right.index : right.index - left.index));
    return sorted[0]!.local ? flightBeforeLanding(sorted) : sorted;
  }
  // Unknown offsets cannot be compared to instants. The feed's own monotone
  // order can place them, but a shuffled or directionless mixture cannot, unless
  // the order data is all that has no offset: a line's first scan states its own.
  if (direction === null) {
    const made = new Map(scans.map((scan) => [scan, madeAt(scan)]));
    if ([...made.values()].every((at) => at !== undefined)) {
      return scans.sort((left, right) => made.get(right)! - made.get(left)! || right.index - left.index);
    }
    throw new IndeterminateError(PROVIDER, 'WhatsShip returned history with an unresolved clock order');
  }
  const ordered = direction ? scans : scans.reverse();
  const previous = new Map<boolean, number>();
  for (const { local, at } of ordered) {
    const before = previous.get(local);
    if (before !== undefined && at > before) throw new IndeterminateError(PROVIDER, 'WhatsShip returned history with an inconsistent clock order');
    previous.set(local, at);
  }
  return ordered;
}

const BRITISH_COLUMBIA = /,\s*British Columbia$/i;
const BRITISH_COLUMBIA_ZONE = 'America/Vancouver';

/**
 * GOFO Canada's scans in British Columbia, from the first that names GOFO on: WhatsShip writes them on a calendar that
 * still keeps the province on Pacific time, an hour before GOFO's own on Vancouver's clock, which stays on UTC-7. A scan
 * that names no place, such as a round, is where the one before it was. Scans newest first.
 */
function gofoInBritishColumbia(scans: Scan[]): Scan[] {
  let gofo = false;
  let there = false;
  for (const { event, local } of [...scans].reverse()) {
    gofo ||= /\bGOFO\b/.test(event.description ?? '');
    if (event.location) there = BRITISH_COLUMBIA.test(event.location);
    const instant = gofo && there && local ? isoTime(event.local_time, GOFO_CLOCK_ZONE) : null;
    if (!instant) continue;
    const shown = DateTime.fromMillis(instant.timestamp, { zone: BRITISH_COLUMBIA_ZONE });
    Object.assign(event, { local_time: shown.toFormat("yyyy-LL-dd'T'HH:mm:ss"), time: shown.toISO({ suppressMilliseconds: true }),
      time_zone: BRITISH_COLUMBIA_ZONE, time_zone_basis: 'carrier' });
  }
  return scans;
}

/** The rows only JiaYou's feed has: the last mile's number, and the notices of UniUni and Neighbour Express that they expect the parcel. */
const JIAYOU_NUMBER = /^new tracking number assigned\b/i;
const UNIUNI_NOTICE = /^shipping information received\. your parcel is on its way to uniuni\b/i;
const NB_NOTICE = /^shipment data generated in nb system\b/i;
/** Canada Post's notice of the sender's data, as JiaYou's feed copies it. */
const CANADA_POST_NOTICE = /^electronic information submitted by shipper\.?$/i;
/** Toronto's clock: that of Canada Post's own answer and of Neighbour Express's depot. */
const TORONTO = 'America/Toronto';

/** Whether a list is JiaYou's feed, read by its instants: one that also holds wall clocks is read in its own order, which a moved row would break. */
const fromJiaYou = (scans: readonly Scan[]) => !scans.some(({ local }) => local)
  && scans.some(({ event }) => [JIAYOU_NUMBER, UNIUNI_NOTICE, NB_NOTICE].some((row) => row.test(event.description ?? '')));
/** The digits of a row of that feed behind China's offset, which WhatsShip writes on all of them, or null. */
const digitsOf = ({ event }: Scan) => (event.time?.endsWith('+08:00') && !event.provider_code ? event.time.slice(0, 19) : null);

/**
 * JiaYou copies the notices of the lines that deliver in Canada with their own digits: Canada Post's on Toronto's clock and
 * UniUni's on UTC, as JiaYou's adapter dates them. Neighbour Express's comes on either, and JiaYou's page tells them apart by a
 * town WhatsShip drops: it goes on the clock that puts it beside UniUni's, as both hear of the parcel at once.
 */
function partnerNotices(scans: Scan[]): Scan[] {
  if (!fromJiaYou(scans)) return scans;
  const uniuni = scans.filter(({ event }) => UNIUNI_NOTICE.test(event.description ?? '')).map((scan) => isoTime(digitsOf(scan), 'UTC')?.timestamp ?? Number.NaN);
  const zoneOf = (wording: string, digits: string) => (CANADA_POST_NOTICE.test(wording) ? TORONTO : UNIUNI_NOTICE.test(wording) ? 'UTC'
    : NB_NOTICE.test(wording) ? ['UTC', TORONTO].find((zone) => uniuni.some((at) => Math.abs(isoTime(digits, zone)!.timestamp - at) <= SAME_MOMENT_MS)) : undefined);
  return scans.map((scan) => {
    const digits = digitsOf(scan);
    const zone = digits ? zoneOf(scan.event.description ?? '', digits) : undefined;
    const own = zone ? isoTime(digits, zone) : null;
    return own ? { ...scan, at: own.timestamp, event: { ...scan.event, time: own.iso, time_zone: zone, time_zone_basis: 'carrier' } } : scan;
  });
}

/** JiaYou's own rows after the landing, up to its hand-over to the line that delivers, and the first words of Canada Post's scans there. */
const AFTER_LANDING = /^your (?:parcel (?:has been collected from the|had been recovery from) airline|parcel has arrived at customs inbound warehouse|package has been handed over to the courier supplier)\b/i;
/** The release by Canada's border, which can come before that collection, and a flight's booking, which can name Canada and is written in China. */
const RELEASED = /^your parcel has been released by customs\b/i;
const BOOKED = /^your parcel (?:is|has) expected to\b/i;
const CANADA_POST_SCAN = /^item (?:was released by customs|processed|in transit|arrived|departed|out for delivery)\b/i;

/**
 * JiaYou's rows in Canada have the digits of the place there: those that name the country alone, from the border's approval
 * of the parcel's data on, and every row after its collection from the airline, the delivering line's among them, whose towns
 * WhatsShip drops. It writes China's offset behind them, thirteen to sixteen hours early, so that a landing can stand before its
 * take-off: these rows keep their wall clock alone, which the host dates in Canada. They are placed among the others on
 * Toronto's clock.
 */
function rowsInCanada(scans: Scan[]): Scan[] {
  if (!fromJiaYou(scans) || listsNewestFirst(scans.map(({ event }) => event)) === true) return scans;
  const first = scans.findIndex(({ event }) => AFTER_LANDING.test(event.description ?? '') || CANADA_POST_SCAN.test(event.description ?? ''));
  return scans.map((scan, at) => {
    const digits = digitsOf(scan);
    const wording = scan.event.description ?? '';
    if (!digits || BOOKED.test(wording) || !(/^canada$/i.test(scan.event.location ?? '') || RELEASED.test(wording) || (first >= 0 && at >= first))) return scan;
    const event: CarrierEvent = { ...scan.event, local_time: digits };
    delete event.time;
    return { ...scan, at: isoTime(digits, TORONTO)?.timestamp ?? scan.at, event };
  });
}

/** Stages that show the parcel has moved. A customs filing or a problem can come before it has. */
const MOVED: ReadonlySet<string> = new Set(['accepted', 'in_transit', 'out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered', 'returned']);
/** How long after the first movement an arrival is still that moment's record. */
const SAME_MOMENT_MS = 60_000;

/**
 * WhatsShip's arrival at its origin facility (`FIRST_MILE_ARRIVE`) after a scan that moved the parcel, such as the
 * partner feed's "Shipment arrived at facility" and "Sent to next destination" before it, is a hand-over on the way
 * rather than the parcel's intake: in transit, as the feed's sequence reads it. Scans newest first.
 */
function readLateArrivals(scans: Scan[]): Scan[] {
  let first: Scan | undefined;
  for (const scan of [...scans].reverse()) {
    const { event } = scan;
    if (first && event.provider_code === 'FIRST_MILE_ARRIVE' && event.stage === 'accepted'
      && !(scan.local === first.local && scan.at - first.at <= SAME_MOMENT_MS)) event.stage = 'in_transit';
    if (!first && event.stage && MOVED.has(event.stage)) first = scan;
  }
  return scans;
}

/**
 * The carrier of the last mile and its number, from the record's `TrackingNumber` and the name beside it. The name
 * counts when that carrier's rules offer the number; WhatsShip also writes names no catalog holds ("US SWIFTX"), or a
 * line that ships under another's label, and there the number names its carrier when one carrier's rules claim it.
 */
function lastMile(item: Record<string, unknown>, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const raw = typeof item.TrackingNumber === 'string' && item.TrackingNumber.length <= 64 ? normalizeTrackingNumber(item.TrackingNumber) : '';
  const reference = USPS_ROUTING_BARCODE.test(raw) ? uspsPackageIdentifier(raw) ?? '' : raw;
  if (!/^[A-Z0-9]{8,40}$/.test(reference) || !/\d/.test(reference) || reference === number) return {};
  const match = detectCarrierMatch(reference);
  const named = [item.LastMileCarrierName, item.ProviderName, item.CarrierName].map((name) => (typeof name === 'string' ? carrierIdFromPartner(clean(name, 80)) : undefined))
    .find((carrier) => carrier && (match.candidates as string[]).includes(carrier));
  const carrier = named ?? (match.confidence === 'high' ? match.carrier : undefined);
  return { ...(carrier && carrier !== 'whatsship' ? { delivery_carrier: carrier } : {}), delivery_tracking_number: reference };
}

// DPD's delivery names who took the parcel.
const TAKEN_BY = /^delivered consignee:\s*(\S.*)$/i;

/** The official guest read binds WhatsShip's order reference, not a partner's alias. */
export function parseWhatsShip(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizeWhatsShipNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'WhatsShip returned an invalid envelope');
  if (payload.error === 'Tracking number not exist!' && payload.status === 422
    && Object.keys(payload).length === 2) throw new NotFoundError(PROVIDER);
  if (Object.hasOwn(payload, 'error') || (Object.hasOwn(payload, 'status') && payload.status !== 200)) {
    throw new IndeterminateError(PROVIDER, 'WhatsShip did not complete the lookup');
  }
  if (!isRecord(payload.Item)) throw new SchemaError(PROVIDER, 'WhatsShip returned no shipment record');
  const item = payload.Item;
  // 57track finds a WS reference only whole: another case, a digit off or a missing suffix is not found. Once the line
  // takes the parcel, the record's OrderNumber becomes the line's own number, so a record named by another number is
  // kept, while any WS reference it names must be the one asked.
  const order = typeof item.OrderNumber === 'string' && item.OrderNumber.length <= 64 ? normalizeTrackingNumber(item.OrderNumber) : '';
  const named = Object.values(item).filter((value): value is string => typeof value === 'string' && isWhatsShipReference(value));
  if (!order || (order.startsWith('WS') && order !== number) || named.some((value) => normalizeTrackingNumber(value) !== number)) {
    throw new SchemaError(PROVIDER, 'WhatsShip returned another whole order reference');
  }
  if (!Array.isArray(item.OrderTrackingDetails) || item.OrderTrackingDetails.length > MAX_ROWS || !item.OrderTrackingDetails.every(isRecord)) {
    throw new SchemaError(PROVIDER, 'WhatsShip returned an invalid or oversized scan history');
  }
  if (!item.OrderTrackingDetails.length) throw new NoHistoryError(PROVIDER, 'WhatsShip lists the order without scans', { reason: 'listed' });
  const seen = new Set<string>();
  const events = readLateArrivals(gofoInBritishColumbia(newestFirst(partnerNotices(rowsInCanada(withKnownDoors(item.OrderTrackingDetails.map(scan))))))).map(({ event }) => event).filter(event => {
    const key = JSON.stringify(event);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // A notice that moves nothing, such as the proof listed seconds after its delivery, leaves the headline to the scan before it.
  const latest = events.find((event) => !movesNothing(event, statusMap)) ?? events[0]!;
  // Neither the envelope's TimeStamp nor an older delivery advances the latest scan.
  const stage = latest.stage as Stage | undefined;
  const current = stage ? { stage, status: languageStageStatus(stage), source: latest.stage_source } : undefined;
  const destination = countryCode(item.CountryCode);
  const taker = stage === 'delivered' ? clean(TAKEN_BY.exec(latest.description!)?.[1], 120) : '';
  return { status: current?.status ?? 'unknown', ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}), last_status_text: latest.description, last_update: latest.time ?? null, last_update_local: latest.local_time ?? null,
    expected_delivery: null, ...(current?.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(/\p{L}/u.test(taker) ? { signed_by: taker } : {}),
    ...(destination ? { destination_country: destination } : {}), ...lastMile(item, number),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}), events: events.slice(0, MAX_EVENTS) };
}
