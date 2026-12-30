import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { shownPlace as namedPlace } from '../../core/result/noPlace.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { plannedEvent, plannedEvents, type PlannedEvent } from '../../core/result/planned.js';
import { HANDOVER_WORDS } from '../../core/status/handover.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { firstOccurrence, usStateTimeZone } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { countryZones, mainZone, otherRegionZones } from '../../places/zones.js';
import { readDhlRoundLoading } from '../dhl/loading.js';
import { DHL_PAKET_ROW, DHL_PAKET_ZONE } from '../dhl/paket-rows.js';
import { hualeiLeftAt } from '../gzyl/usps-rows.js';
import { isPosteOrderNotice, posteOrderNoticeTime } from '../poste-italiane/relay.js';
import { imileOrderClosed, imileRelayedReturn, readImileStationReturns } from '../imile/status.js';
import { isShouwuFlightForecast, shouwuSendsBack, shouwuStage, shouwuStatusLabel, shouwuStatusStage, shouwuTimerRow } from './status.js';
import { withoutEmail } from '../../core/result/email.js';
import {
  offsetPlace, placeBefore, readPlace, wholeWording, withoutOwnPlace, withoutRelayedLabel, withoutRelayedPlace, withoutRepeat, withoutZipCode,
  withRelayedPostcode, zipCodeApart,
} from './place.js';

export const PROVIDER = 'Shouwu International';
// One parcel's reply is a few kilobytes.
export const SHOUWU_MAX_BYTES = 256 * 1024;

// SWECN, twelve digits and YQ: the waybills the tracker answers.
const NUMBER = /^SWECN\d{12}YQ$/;
const STATUS = /^[A-Z][A-Z0-9_]{0,63}$/;
const COUNTRY = /^[A-Z]{2}$/;
// Epoch seconds. The page reads the first ten digits, so milliseconds read as the same second.
const EPOCH = /^\d{10}(?:\d{3})?$/;
// The zone Shouwu's back office reads every scan's wall clock in.
const BACK_OFFICE = 'Asia/Shanghai';
// A facility's or a town's name alone, without a digit, as a postcode or a street number has: the place a scan's clock is judged by.
const PLACE = /^\p{L}[\p{L}\p{M} .,'’()&/-]{0,59}$/u;
// A row an agent files under a country's code, or under an airport's.
const COUNTRY_CODE = /^[A-Z]{2}$/;
const AIRPORT_CODE = /^[A-Z]{3}$/;
// Shouwu's or an agent's own note: Chinese, without a word in Latin letters.
const CHINESE_NOTE = /^(?!.*[A-Za-z]{2})(?=.*\p{Script=Han})/su;
// iMile, the delivering partner in Italy, opens its rows with its centre and gives a missed delivery's reason in angle brackets.
const IMILE_CENTRE = /^【[^】]+】/u;
const REASON = /^<[^<>]+>$/;
// The Spanish last mile's wording in the agent's feed: capitals, as "MANIFESTED OR RECORDED" and "IN DELIVERY".
const SPANISH_LAST_MILE = /^[A-Z][A-Z ]*$/;
// Colis Privé's notices, which Shouwu relays on its line into France, name the carrier that delivers the parcel, though not its number.
const COLIS_PRIVE = /\bColis Priv[ée]/i;
// Its rows without a place, that notice of the sender's data in French or English among them.
const COLIS_PRIVE_ROW = /\bColis Priv[ée]|^Votre colis est en cours de préparation par l.expéditeur\b|^Your package is being prepared by the sender and will be handed over to us soon\b/i;
const COLIS_PRIVE_ZONE = 'Europe/Paris';
// An agent's own milestones abroad in its template's words, written without a place.
const AGENT_MILESTONE = /^Shipment (?:arrived in the destination country|(?:started|completed) the customs clearance process at destination|is out for delivery)$/;
// The last of them stands for the hand-over to the last mile, an hour or two after the clearance and a day or more
// before any delivery: not the round, so it is shown as that hand-over. The round's own row names its place, or a sentence
// after a pipe.
const HANDED_TO_LAST_MILE = 'Shipment is out for delivery';
// An agent's flight out of China and its landing abroad, and the shortest such a flight takes.
const FLIGHT_OUT = /\bflight (?:departure|departed|has departed)\b|\bdeparted from (?:export )?airport\b/i;
const FLIGHT_IN = /\bflight (?:arrival|arrived|has arrived)\b|\barrived (?:at airport of destination|at destination airport|in the destination country)\b/i;
const SHORTEST_FLIGHT_S = 9 * 3600;
// The parcel's landing in the United States at "York": the line drops the first word of New York, and no York has an airport
// a flight from China lands at.
const LANDING = /^package arrived at destination country$/i;
// How far from Beijing's clock a country lies for that flight to reach it.
const FAR_MINUTES = 5 * 60;
// How much later iMile's rows in Europe stand once they come a second time: their local time turned into Beijing's
// with the summer offset, in winter too.
const IMILE_LATE_S = 6 * 3600;
// Two rows of an agent's timer in words other lines use too, and the export clearance it sets before them, under a place
// only it names.
const TIMER_ARRIVAL = /^Shipment (?:arrived in the destination country|started the customs clearance process at destination)$/;
const TIMER_EXPORT = 'Shipment started the customs clearance process at origin';
const TIMER_ORIGIN = 'sz';
// The timer's job runs every ten minutes, so it writes a row within that of its clock.
const TIMER_SLACK_S = 900;
const MAX_ENTRIES = 20;
// What the line goes on writing about a round it has told, in one fixed order, at any hour and for days after it.
const ROUND_TOLD_AGAIN = new RegExp(String.raw`^(?:the shipment has been loaded onto the delivery vehicle|shipment is out for delivery) \| (?:${[
  'the out-for-delivery scan is on record', 'the shipment is on the delivery route', 'the courier is heading to the delivery address',
  'delivery to the recipient address is in progress', 'the parcel is still out with the courier', 'the shipment has not been signed for',
  'the delivery round is still open'].join('|')})\.?$`, 'i');
// The round Shouwu adds once its last mile has delivered, two hours before the delivery to the second.
const ADDED_ROUND = 'shipment is out for delivery';
const ADDED_ROUND_S = 2 * 3600;
// How far a write time may stray from the clocks it is compared with.
const CLOCK_SLACK_S = 600;
// How long after its epoch a row's instant is when its digits are UTC's: a row on a clock in the United States comes hours later still.
const UTC_BEHIND_S = 8 * 3600;
// The state a last mile's town or facility in the United States names: "SAMPLE CITY, OK", "SAMPLE CITY OK DISTRIBUTION CENTER".
const NAMED_STATE = /[ ,]([A-Z]{2})(?=$|[ ,])/g;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
/** The stages that bear out an Undelivered status: the round it failed, or what followed the failure. */
const FAILURE_EVIDENCE: ReadonlySet<string> = new Set(['out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'returned', 'exception']);
// Shouwu writes its receipt on schedule, two hours after the order data; one written a day or more after it is the
// handover itself, which the first movement follows within a day.
// Some parcels carry both in capitals.
const ORDER_DATA = 'shipment information received';
const RECEIPT = 'carrier received the shipment';
const LATE_RECEIPT_S = 86_400;
// Its partner's collection comes from the same timer, 12 hours and 18 minutes after the order data, a second either way.
const PARTNER_PICKUP = 'picked up by shipping partner';
const TIMED_PICKUP_S = 44_280;
const FIRST_FACILITY = 'Shipment arrived at a carrier facility';
// Its agent can file the import clearance under China's code, after the flight landed in the destination and before that
// country's customs release the parcel.
const LANDED = 'The flight has arrived.';
const CLEARANCE = 'Customs clearance in progress';
// FedEx's collection at Shouwu's depot abroad, or the line's own from the sender when nothing moved the parcel before.
const PICKED_UP = 'Picked up';
/**
 * The stages each status covers without naming them, as the page explains
 * the status: a newest scan staged one of them refines it. Shouwu's four
 * statuses name no handover, customs, delivery round, pickup point or return.
 */
const REFINES: Partial<Record<Stage, ReadonlySet<string>>> = {
  registered: new Set(['accepted']),
  in_transit: new Set(['accepted', 'customs', 'out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'returned', 'exception']),
  failed_attempt: new Set(['ready_for_pickup', 'returned', 'exception']),
  // Delivered does not say to whom: a return delivered to its sender is returned, and a parcel the last mile delivered to
  // a pickup point waits there. The recipient's collection has a scan of its own.
  delivered: new Set(['returned', 'ready_for_pickup']),
};

/** A Shouwu waybill in capitals; anything else is not one Shouwu issues. */
export function normalizeShouwuNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Shouwu International waybills are SWECN, twelve digits and YQ');
  return number;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Shouwu returned an invalid ${key}`);
  return clean(value, maxLength);
}

/**
 * A scan's wall clock, from epoch seconds as a number or digits. Shouwu's
 * back office reads a scan's wall clock on Beijing time, an airline's or a
 * delivering partner's abroad too, so the epoch shows the scan's own wall
 * clock in Beijing (`onEpoch` names the rows abroad it does not). The page
 * shows no time for an empty or zero value, and neither is read as one.
 */
function scanClock(row: Record<string, unknown>): { seconds: number; wall: string } | null {
  const value = row.traceTime;
  if (value === null || value === undefined || value === '' || value === 0) return null;
  const digits = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' ? value.trim() : '';
  const seconds = EPOCH.test(digits) ? Number(digits.slice(0, 10)) : 0;
  if (seconds <= 0) throw new SchemaError(PROVIDER, 'Shouwu returned an invalid scan time');
  return clockAt(seconds);
}

/** An epoch and the wall clock it shows in Beijing. */
function clockAt(seconds: number): { seconds: number; wall: string } {
  return { seconds, wall: DateTime.fromSeconds(seconds, { zone: BACK_OFFICE }).toFormat("yyyy-MM-dd'T'HH:mm:ss") };
}

/**
 * Whether a scan's epoch is its instant though its place is abroad: a note an
 * agent writes in China under the destination's code, iMile's rows, which iMile
 * dates with their offset, an agent's own rows under an airport's code and its
 * milestones without a place.
 */
function onEpoch(row: Record<string, unknown>, description: string, location: string): boolean {
  if (IMILE_CENTRE.test(description)) return true;
  if (COUNTRY_CODE.test(location)) return CHINESE_NOTE.test(description) || REASON.test(description);
  if (!location) return AGENT_MILESTONE.test(description) && text(row, 'traceType', 64) === 'TRACE_TYPE_TAIL';
  return AIRPORT_CODE.test(location) && text(row, 'traceType', 64) === 'TRACE_TYPE_TAIL';
}

/** Whether a row read at its epoch is an agent's own, not iMile's or a note written in China. */
function isAgents(description: string): boolean {
  return !IMILE_CENTRE.test(description) && !REASON.test(description) && !CHINESE_NOTE.test(description);
}

/**
 * Whether a provider's copy of a row, which gives its epoch and neither its feed nor its write time, is read on
 * its place's clock: one placed outside China, but iMile's and a note written in China.
 */
export function shouwuCopyAbroad(location: string, description: string): boolean {
  const named = location.trim();
  return named !== '' && !/\p{Script=Han}|\bchina\b|^cn\b/iu.test(named) && isAgents(description.trim());
}

/** Whether a row is an agent's hand-over to the last mile, though it speaks of the round. */
function handedToLastMile(row: Record<string, unknown>, description: string): boolean {
  return description === HANDED_TO_LAST_MILE && !text(row, 'traceLocation', 120) && text(row, 'traceType', 64) === 'TRACE_TYPE_TAIL';
}

/** When Shouwu wrote a row (`createTs`), in epoch seconds; null without a readable one. */
function writtenAt(row: Record<string, unknown>): number | null {
  const value = row.createTs;
  const digits = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' ? value.trim() : '';
  return EPOCH.test(digits) ? Number(digits.slice(0, 10)) : null;
}

/**
 * The rows an agent's timer writes, not a scan: the export clearance and every step abroad, the delivery included. Each
 * stands whole hours after the one before, at its minute and second, and is written within minutes of its clock. The
 * timer's own words tell a row; in words other lines use, its place and prompt writing do under the United States, and
 * under another country's code the minute and second it shares with another such row.
 */
function timerRows(rows: readonly { row: Record<string, unknown>; clock: { seconds: number } | null; description: string; clockPlace: string }[]): ReadonlySet<unknown> {
  const set = rows.filter(({ row, clock, description, clockPlace }) => {
    if (!clock || text(row, 'traceType', 64) !== 'TRACE_TYPE_TAIL') return false;
    if (!COUNTRY_CODE.test(clockPlace)) return description === TIMER_EXPORT && clockPlace === TIMER_ORIGIN;
    return shouwuTimerRow(description) || TIMER_ARRIVAL.test(description);
  }).filter(({ row, clock, description }) => {
    const written = writtenAt(row);
    return shouwuTimerRow(description) || (written !== null && written >= clock!.seconds && written - clock!.seconds <= TIMER_SLACK_S);
  });
  const beat = ({ clock }: { clock: { seconds: number } | null }) => clock!.seconds % 3600;
  return new Set(set.filter((one) => shouwuTimerRow(one.description) || one.clockPlace === TIMER_ORIGIN || one.clockPlace === 'US'
    || set.some((other) => other.clock!.seconds !== one.clock!.seconds && beat(other) === beat(one))).map(({ row }) => row));
}

/** Whether a row is filed under a facility's name, as iMile's centres are, in the agent's feed. */
function atCentre(row: Record<string, unknown>): boolean {
  const place = text(row, 'traceLocation', 120);
  return place !== '' && !COUNTRY_CODE.test(place) && !AIRPORT_CODE.test(place) && text(row, 'traceType', 64) === 'TRACE_TYPE_TAIL';
}

/**
 * When Shouwu began to write iMile's rows six hours late (`IMILE_LATE_S`), in epoch seconds: the first write of a row
 * that stands there already, in the same words at the same centre, six hours earlier to the second. Infinity without one.
 */
function imileLateFrom(rows: readonly { row: Record<string, unknown>; clock: { seconds: number } | null; place: string; description: string }[]): number {
  const centred = rows.filter(({ row, clock }) => clock && atCentre(row));
  const key = (seconds: number, place: string, description: string) => JSON.stringify([seconds, place, description]);
  const written = new Map(centred.map(({ row, clock, place, description }) => [key(clock!.seconds, place, description), writtenAt(row)]));
  let from = Infinity;
  for (const { row, clock, place, description } of centred) {
    const first = written.get(key(clock!.seconds - IMILE_LATE_S, place, description));
    const again = writtenAt(row);
    if (first && again && again > first) from = Math.min(from, again);
  }
  return from;
}

/**
 * Whether a row's write time shows that its epoch is its instant: a row under a
 * country's code or without a place, written after its epoch but before the
 * earliest instant its Beijing wall clock stands for anywhere in that country, or
 * in the destination for a row without a place. A row is not written before it
 * happens, so its wall clock cannot be its place's.
 */
function writtenBeforeWallClock(row: Record<string, unknown>, clock: { seconds: number; wall: string }, location: string, destination: string): boolean {
  const written = writtenAt(row);
  if (written === null || written < clock.seconds - CLOCK_SLACK_S) return false;
  const earliest = earliestWallInstant(clock.wall, location, destination);
  return earliest !== null && written < earliest - CLOCK_SLACK_S;
}

/**
 * The earliest instant, in epoch seconds, a Beijing wall clock stands for in the country of a
 * row under a country's code, or in the destination for a row without a place or under a code
 * that names no country, as "EU"; null otherwise.
 */
function earliestWallInstant(wall: string, location: string, destination: string): number | null {
  const named = COUNTRY_CODE.test(location) ? countryZones(location) : [];
  const zones = named.length ? named : (!location || COUNTRY_CODE.test(location)) && destination ? countryZones(destination) : [];
  return zones.length ? Math.min(...zones.map((zone) => firstOccurrence(DateTime.fromISO(wall, { zone })).toSeconds())) : null;
}

/** Whether a place is a town or a facility in the United States, by the state it names. */
const inUsState = (place: string): boolean => [...place.matchAll(NAMED_STATE)].some(([, state]) => usStateTimeZone(state) !== null);

/**
 * Whether the back office takes a parcel's last mile in the United States at its instants: it wrote a row that names a
 * town or a facility there within hours of its epoch, before the row's digits had come on any clock from UTC westwards.
 * It writes a parcel's first rows a day late, when their write time says nothing: they are the same last mile's.
 */
function usLastMileOnEpoch(rows: readonly { row: Record<string, unknown>; clock: { seconds: number } | null; clockPlace: string }[], destination: string): boolean {
  return destination === 'US' && rows.some(({ row, clock, clockPlace }) => {
    const late = clock && text(row, 'traceType', 64) === 'TRACE_TYPE_TAIL' && inUsState(clockPlace) ? (writtenAt(row) ?? Infinity) - clock.seconds : Infinity;
    return late >= -CLOCK_SLACK_S && late < UTC_BEHIND_S - CLOCK_SLACK_S;
  });
}

/**
 * From when an agent's rows abroad are their place's wall clock though rows like them are the epoch's
 * instant (`onEpoch`): its flight's landing, once the epochs would have it land in Europe or America
 * less than nine hours after it left China. Infinity without one.
 */
function landingOnWall(rows: readonly { row: Record<string, unknown>; clock: { seconds: number; wall: string } | null; description: string }[],
  destination: string): number {
  const zones = destination ? countryZones(destination) : [];
  let from = Infinity;
  if (!zones.length) return from;
  const agent = rows.filter(({ row, clock }) => clock && text(row, 'traceType', 64) === 'TRACE_TYPE_TAIL')
    .map(({ row, clock, description }) => ({ row, clock: clock!, description }));
  const departures = agent.filter(({ description }) => FLIGHT_OUT.test(description)).map(({ clock }) => clock.seconds);
  for (const { row, clock, description } of agent) {
    if (!FLIGHT_IN.test(description) || writtenBeforeWallClock(row, clock, '', destination)) continue;
    const left = Math.max(...departures.filter((seconds) => seconds < clock.seconds));
    const far = zones.every((zone) => Math.abs(DateTime.fromSeconds(clock.seconds, { zone }).offset - 480) >= FAR_MINUTES);
    if (far && clock.seconds - left < SHORTEST_FLIGHT_S) from = Math.min(from, clock.seconds);
  }
  return from;
}

/**
 * Whether a row is the Spanish last mile's, in capitals without a place in the agent's feed, whose wall
 * clock is UTC's: its manifest record comes eight hours to the second before Shouwu's receipt of the
 * order data, so its clock went into the back office as Beijing's.
 */
function onUtcWall(row: Record<string, unknown>, description: string, location: string, destination: string): boolean {
  return destination === 'ES' && !location && SPANISH_LAST_MILE.test(description) && text(row, 'traceType', 64) === 'TRACE_TYPE_TAIL';
}

/**
 * A row whose place states the offset of its wall clock, as a US last mile's rows do, when a zone of that state or
 * country keeps the offset then: that wall clock under it. Null otherwise.
 */
function onOffset(place: string, wall: string): Pick<CarrierEvent, 'time' | 'time_zone' | 'time_zone_basis'> | null {
  const stated = offsetPlace(place);
  if (!stated) return null;
  const main = usStateTimeZone(stated.state);
  const zones = stated.country ? countryZones(stated.country) : main ? [main, ...otherRegionZones('US', stated.state!)] : [];
  const at = DateTime.fromISO(`${wall}${stated.offset}`, { setZone: true });
  const zone = zones.find((own) => at.isValid && at.setZone(own).offset === at.offset);
  // A country of several clocks keeps the offset in more than one zone: its place names none.
  return zone ? { time: at.toISO({ suppressMilliseconds: true })!,
    ...(stated.country && zones.length > 1 ? {} : { time_zone: zone }), time_zone_basis: 'carrier' } : null;
}

/** A row whose Beijing wall clock is UTC's. */
function onUtc(wall: string): Pick<CarrierEvent, 'time' | 'time_zone' | 'time_zone_basis'> {
  return { time: DateTime.fromISO(wall, { zone: 'UTC' }).toISO({ suppressMilliseconds: true })!, time_zone: 'UTC', time_zone_basis: 'carrier' };
}

/**
 * DHL Paket's rows in its own words without a place, its notice of the sender's data before the line's flight among them:
 * their digits are Germany's, as on the rows of the same words that name the recipient's town, unless the back office
 * wrote the row before that clock. Null for another row.
 */
function onDhlPaket(row: Record<string, unknown>, clock: { seconds: number; wall: string }, description: string, location: string,
  destination: string): Pick<CarrierEvent, 'time' | 'time_zone' | 'time_zone_basis'> | null {
  if (location || !DHL_PAKET_ROW.test(description) || writtenBeforeWallClock(row, clock, 'DE', destination)) return null;
  return { time: firstOccurrence(DateTime.fromISO(clock.wall, { zone: DHL_PAKET_ZONE })).toISO({ suppressMilliseconds: true })!,
    time_zone: DHL_PAKET_ZONE, time_zone_basis: 'carrier' };
}

/**
 * Colis Privé's rows without a place, its notices before the parcel leaves China: their digits are Paris's. Its batches at
 * 06:30, 11:30 and 18:30 there tell of orders Shouwu took in minutes to hours before; on China's clock nearly every notice
 * would come before the order itself. Null for another row, or one the back office wrote before that clock.
 */
function onColisPrive(row: Record<string, unknown>, clock: { seconds: number; wall: string }, description: string, location: string,
  destination: string): Pick<CarrierEvent, 'time' | 'time_zone' | 'time_zone_basis'> | null {
  if (location || !COLIS_PRIVE_ROW.test(description) || writtenBeforeWallClock(row, clock, 'FR', destination)) return null;
  return { time: firstOccurrence(DateTime.fromISO(clock.wall, { zone: COLIS_PRIVE_ZONE })).toISO({ suppressMilliseconds: true })!,
    time_zone: COLIS_PRIVE_ZONE, time_zone_basis: 'carrier' };
}

/** A row read at its epoch, on the back office's clock. */
function onBackOffice(seconds: number): Pick<CarrierEvent, 'time' | 'time_zone' | 'time_zone_basis'> {
  return { time: DateTime.fromSeconds(seconds, { zone: BACK_OFFICE }).toISO({ suppressMilliseconds: true })!,
    time_zone: BACK_OFFICE, time_zone_basis: 'carrier' };
}

/**
 * The facility or town a scan's clock is judged by, from its place without the country's code: a post office's town
 * and state without its ZIP code, and none for a place with a digit of its own, as an address has.
 */
function clockPlace(named: string): string {
  const name = withoutZipCode(named);
  return PLACE.test(name) ? name : '';
}

/** The place a scan shows: its own, with its postcode as a part of its own, and none for one without a letter. */
const shownPlace = (named: string, wording: string): string => withRelayedPostcode(/\p{L}/u.test(named) ? zipCodeApart(named) : '', wording);

/**
 * Whether one copy of a scan says more of where it was than another: a place beside none, or beside its country's code
 * alone, and another country beside the destination's, which Shouwu can file an announcement under.
 */
function placesBetter(place: string, than: string, destination: string): boolean {
  if (!namedPlace(place)) return false;
  return !than || COUNTRY.test(than) && place !== than && (!COUNTRY.test(place) || than === destination);
}

/** Whether a clock on a minute's first second is another's to the minute. */
const toMinuteOf = (minute: number, seconds: number): boolean => minute % 60 === 0 && Math.floor(seconds / 60) === minute / 60;

interface Parcel {
  status: string;
  country: string;
  events: CarrierEvent[];
  /** The newest scan's epoch seconds, or -Infinity without a scan. */
  newest: number;
  /** The rows an agent's timer wrote, newest first, held back from the scans. */
  timed: CarrierEvent[];
}

/** The stages that put the parcel in the recipient's town. */
const AT_RECIPIENT: ReadonlySet<string> = new Set(['out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered']);

/**
 * The recipient's town, which one agent files most of its rows under, the flight's take-off in China and its later landing
 * among them: a town both happen at is where the parcel goes, not where it is. Empty without one.
 */
function recipientTown(rows: readonly { clock: { seconds: number } | null; description: string; location: string }[]): string {
  const flights = rows.filter(({ clock, location }) => clock && location && !COUNTRY_CODE.test(location) && !AIRPORT_CODE.test(location));
  const landings = flights.filter(({ description }) => FLIGHT_IN.test(description));
  return flights.find((left) => FLIGHT_OUT.test(left.description)
    && landings.some(({ clock, location }) => location === left.location && clock!.seconds > left.clock!.seconds))?.location ?? '';
}

/** One entry of the reply: its status, its destination and its scans, newest first, without rows that have no wording or time or repeat one. */
function readParcel(entry: Record<string, unknown>, order: Record<string, unknown>): Parcel {
  const status = text(order, 'traceStatus', 64);
  if (status && !STATUS.test(status)) throw new SchemaError(PROVIDER, 'Shouwu returned an invalid status');
  const country = text(order, 'countryCodeTwo', 8).toUpperCase();
  const destination = COUNTRY.test(country) ? country : '';
  const rows = entry.traces ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'Shouwu returned a parcel with invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Shouwu returned an oversized history');
  const seen = new Set<string>();
  const scans: { event: CarrierEvent; timestamp: number; clockPlace: string }[] = [];
  const timed: { event: CarrierEvent; timestamp: number }[] = [];
  const read = rows.map((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Shouwu returned an invalid scan');
    // FedEx's rows open with their town, state, country and postcode, a delivery's the recipient's, and USPS's and other
    // last miles' with their own place: the place is the scan's own field, with that postcode, or the town the wording
    // names when that field is a code. A wording said twice is kept once, and without the recipient's e-mail address.
    const place = text(row, 'traceLocation', 120);
    const named = readPlace(place);
    const own = withoutRelayedLabel(withoutOwnPlace(wholeWording(text(row, 'traceDesc')), named));
    const before = placeBefore(own, named);
    const wording = before?.description ?? own;
    const shown = shownPlace(before?.location ?? named, wording);
    return { row, place, clock: scanClock(row), location: shown === 'York' && destination === 'US' && LANDING.test(wording) ? 'New York, NY' : shown, clockPlace: clockPlace(named),
      description: withoutEmail(withoutRepeat(withoutRelayedPlace(wording))) };
  });
  // iMile's rows written from then on stand six hours late, those that came only once too, as the delivery: read at their
  // own time, the second copies are the first ones again.
  const late = imileLateFrom(read);
  for (const scan of read) {
    if (scan.clock && atCentre(scan.row) && (writtenAt(scan.row) ?? -Infinity) >= late) scan.clock = clockAt(scan.clock.seconds - IMILE_LATE_S);
  }
  const town = recipientTown(read);
  if (town) for (const scan of read) if (scan.location === town && !AT_RECIPIENT.has(shouwuStage(scan.description)?.stage ?? '')) scan.location = '';
  // The reply can list one scan twice, a second apart at most, or one copy to the minute: the copy that says less of where
  // it was is left out.
  const told = new Map<string, { seconds: number; location: string }[]>();
  for (const { clock, description, location } of read) if (clock) told.set(description, [...told.get(description) ?? [], { seconds: clock.seconds, location }]);
  const landed = landingOnWall(read, destination);
  const timer = timerRows(read);
  const usInstants = usLastMileOnEpoch(read, destination);
  const delivered = new Set(read.flatMap(({ clock, description }) => (clock && shouwuStage(description)?.stage === 'delivered' ? [clock.seconds] : [])));
  for (const { row, place, clock, description, location, clockPlace } of read) {
    // A row without wording or a time places nothing.
    if (!clock || !description) continue;
    if (description.toLowerCase() === ADDED_ROUND && delivered.has(clock.seconds + ADDED_ROUND_S)) continue;
    if (told.get(description)!.some((copy) => (Math.abs(copy.seconds - clock.seconds) <= 1 || toMinuteOf(clock.seconds, copy.seconds)) && placesBetter(copy.location, location, destination))) continue;
    const key = JSON.stringify([clock.seconds, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (timer.has(row)) {
      const stage = shouwuStage(description)?.stage;
      timed.push({ timestamp: clock.seconds, event: { ...onBackOffice(clock.seconds), ...(location ? { location } : {}), description, ...(stage ? { stage } : {}) } });
      continue;
    }
    const notice = destination === 'IT' && isPosteOrderNotice(description) ? posteOrderNoticeTime(clock.wall)
      : onColisPrive(row, clock, description, location, destination);
    const handed = handedToLastMile(row, description);
    const staged = handed ? { stage: 'in_transit', source: 'carrier_map' } as const : shouwuStage(description);
    scans.push({ timestamp: notice ? Date.parse(notice.time!) / 1000 : clock.seconds, clockPlace, event: {
      local_time: clock.wall,
      ...(notice ?? onOffset(place, clock.wall) ?? onDhlPaket(row, clock, description, location, destination) ?? (onUtcWall(row, description, clockPlace, destination) ? onUtc(clock.wall)
        : (onEpoch(row, description, clockPlace) && !(clock.seconds >= landed && isAgents(description) && !writtenBeforeWallClock(row, clock, '', destination)))
          || writtenBeforeWallClock(row, clock, clockPlace, destination)
          || usInstants && (!clockPlace || clockPlace === 'US' || inUsState(clockPlace)) && text(row, 'traceType', 64) === 'TRACE_TYPE_TAIL' ? onBackOffice(clock.seconds) : {})),
      ...(location ? { location } : {}),
      ...(handed ? { description: HANDOVER_WORDS, original_description: description } : { description }),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  // Newest first; equal instants keep the reply's order, which lists the newest first.
  if (listsNewestFirst(scans.map(({ event }) => event)) === false) scans.reverse();
  scans.sort((left, right) => right.timestamp - left.timestamp);
  const ordered = [...scans].reverse().find(({ event }) => event.description?.toLowerCase() === ORDER_DATA)?.timestamp;
  for (const { event, timestamp } of scans) {
    if (ordered !== undefined && event.description?.toLowerCase() === RECEIPT && event.stage === 'registered' && timestamp - ordered >= LATE_RECEIPT_S) {
      Object.assign(event, { stage: 'accepted', stage_source: 'carrier_map' });
    }
    if (ordered !== undefined && event.description?.toLowerCase() === PARTNER_PICKUP && Math.abs(timestamp - ordered - TIMED_PICKUP_S) <= 1) {
      Object.assign(event, { stage: 'registered', stage_source: 'carrier_map' });
    }
  }
  const landing = destination ? scans.find(({ event }) => event.description === LANDED && event.location === destination) : undefined;
  for (const { event, timestamp } of scans) {
    if (landing && event.description === CLEARANCE && event.location === 'CN' && timestamp > landing.timestamp) event.location = destination;
  }
  // Without a receipt that moved it, the first arrival at a carrier facility right after the order data is the
  // acceptance, and so is a first pickup.
  const oldestFirst = scans.map(({ event }) => event).reverse();
  const moved = oldestFirst.findIndex((event) => event.stage && event.stage !== 'registered');
  const first = moved > 0 && oldestFirst.slice(0, moved).some((event) => event.stage === 'registered') ? oldestFirst[moved] : undefined;
  if ((first?.description === FIRST_FACILITY || first?.description === PICKED_UP) && first.stage === 'in_transit') Object.assign(first, { stage: 'accepted', stage_source: 'carrier_map' });
  // The flight booked and its planned landing are forecasts, notices on the stage of the staged scan before them. So is a
  // round told again: no new round, whatever its day.
  let before: string | undefined;
  for (const event of oldestFirst) {
    if (isShouwuFlightForecast(event.description!) || (before === 'out_for_delivery' && ROUND_TOLD_AGAIN.test(event.description!))) {
      if (before) Object.assign(event, { stage: before, stage_source: 'none' });
    } else if (event.stage) before = event.stage;
  }
  // A wall clock that would land after a newer row read at its epoch, wherever in its country, is read at its
  // epoch too: customs written days late must not come after the round out for delivery.
  let bound = Infinity;
  for (const scan of scans) {
    const { event } = scan;
    if (event.time) {
      bound = Date.parse(event.time) / 1000;
      continue;
    }
    const earliest = earliestWallInstant(event.local_time!, scan.clockPlace, destination);
    if (earliest !== null && earliest > bound) {
      Object.assign(event, onBackOffice(scan.timestamp));
      bound = scan.timestamp;
    }
  }
  // The last mile of a country with several clocks, filed under its code, names its town in the wording alone: nothing
  // says the row is on the town's clock, so it stays on the country's, as its rows without a town are.
  for (const { event, clockPlace: filed } of scans) {
    const zone = !event.time && COUNTRY_CODE.test(filed) && event.location?.endsWith(`, ${filed}`) && countryZones(filed).length > 1 ? mainZone(filed) : null;
    if (zone) Object.assign(event, { time: firstOccurrence(DateTime.fromISO(event.local_time!, { zone })).toISO({ suppressMilliseconds: true })!, time_zone: zone, time_zone_basis: 'place' });
  }
  // DHL's copied loading of the round's vehicle, told from a trunk run's by the scan before it.
  readDhlRoundLoading(scans.map(({ event }) => event));
  readImileStationReturns(scans.map(({ event }) => event));
  // After a row that sent the parcel back, a move or a round is the way back, and a delivery, as DHL's to a business
  // customer after its return to origin, is the return delivered to the sender. A row sending it back after the return was delivered, as the line's "Return to
  // sender" after DPD's, is that same return. iMile's return centre says it in words that mean it with no other carrier, and
  // closes the order seconds later: both say here that the return is under way, where the order closed alone is a problem.
  let returning = false;
  let returned = false;
  for (const { event } of [...scans].reverse()) {
    const sendsBack = shouwuSendsBack(event.description!);
    if (returned && sendsBack && event.stage === 'exception') Object.assign(event, { stage: 'returned', stage_source: 'carrier_map' });
    if (sendsBack || (event.stage === 'returned' && event.stage_source === 'carrier_map')) returning = true;
    else if (returning && event.stage) Object.assign(event, onReturnLeg(event.stage as Stage));
    if (event.stage === 'exception' && (imileRelayedReturn(event.description!) || (returning && imileOrderClosed(event.description!)))) event.return_state = 'under_way';
    if (event.stage === 'returned') returned = true;
  }
  return { status, country: destination, events: scans.map((scan) => scan.event), newest: scans[0]?.timestamp ?? -Infinity,
    timed: timed.sort((left, right) => right.timestamp - left.timestamp).map(({ event }) => event) };
}

/**
 * The reply of the tracking page's `getOrderTrace` lookup:
 * `{"result":{"code":0},"data":[…]}` with one entry per parcel it has under
 * the numbers asked, and none for a number it does not have. Another code
 * is a failed lookup. An entry is `order`, with the number in `orderNo`, the
 * status code in `traceStatus` and the destination in `countryCodeTwo`, and
 * `traces`, each with epoch seconds in `traceTime`, wording in `traceDesc`
 * and a place in `traceLocation`, and its feed in `traceType`. A scan keeps the
 * wall clock its epoch shows in Beijing, for its place to date, unless its
 * epoch is its instant. Only entries naming the whole number asked are read,
 * and of them only those fields.
 */
export function parseShouwu(payload: unknown, raw: string): CarrierResult {
  const number = normalizeShouwuNumber(raw);
  if (!isRecord(payload) || !isRecord(payload.result)) throw new SchemaError(PROVIDER, 'Shouwu returned an invalid reply');
  const outcome = payload.result.code;
  if (typeof outcome !== 'number' || !Number.isInteger(outcome)) throw new SchemaError(PROVIDER, 'Shouwu returned an invalid reply');
  // A failure, such as a request the tracker could not read, has another code and no data.
  if (outcome !== 0) throw new IndeterminateError(PROVIDER, 'Shouwu’s tracker did not complete the lookup');
  const entries = payload.data;
  if (!Array.isArray(entries)) throw new SchemaError(PROVIDER, 'Shouwu returned a reply without its parcels');
  if (entries.length > MAX_ENTRIES) throw new SchemaError(PROVIDER, 'Shouwu returned an oversized reply');

  let found: Parcel | undefined;
  let others = 0;
  for (const entry of entries) {
    if (!isRecord(entry) || !isRecord(entry.order) || typeof entry.order.orderNo !== 'string') {
      throw new SchemaError(PROVIDER, 'Shouwu returned an invalid parcel');
    }
    // As the reply writes it: a reader's slip is put right in the number asked, never in the one answered.
    if (entry.order.orderNo.replace(/\s+/g, '').toUpperCase() !== number) {
      others += 1;
      continue;
    }
    // The page lists every entry under a number; the one with the newest scan is the parcel.
    const parcel = readParcel(entry, entry.order);
    if (!found || parcel.newest > found.newest) found = parcel;
  }
  if (!found) {
    if (others) throw new IndeterminateError(PROVIDER, 'Shouwu answered for another number');
    // The page reads a number missing from the reply as not found.
    throw new NotFoundError(PROVIDER, 'Shouwu International has no parcel under this number');
  }

  const { status: code, country, events, timed } = found;
  // The timer turns the status In Transit, then Delivered, with its rows, so once it has written one the scans decide.
  const ahead: { written_ahead: string[]; planned_events: PlannedEvent[] } | null = timed.length
    ? { written_ahead: [...new Set(timed.map((event) => event.time!))], planned_events: plannedEvents(timed.map(plannedEvent)) } : null;
  const coded = code && !ahead ? shouwuStatusStage(code) : undefined;
  // A record of the booking logged after the parcel moved is no step back.
  const scanned = events.find((event) => event.stage && event.stage_source !== 'none' && event.stage !== 'registered')
    ?? events.find((event) => event.stage && event.stage_source !== 'none');
  // Undelivered speaks of a failed round, and Shouwu keeps it while the parcel moves on. With another newest scan than a
  // round, failure, pickup, return or problem, as a parcel leaving the depot days after the failure or one still between
  // USPS facilities before its first round, the scans decide, unless one before it sends the parcel back to its sender.
  const movedOn = !FAILURE_EVIDENCE.has(scanned?.stage ?? '')
    && !events.some((event) => event.stage === 'returned' || (event.stage === 'exception' && shouwuSendsBack(event.description!)));
  const summary = coded === 'failed_attempt' && events.length && movedOn ? undefined : coded;
  // The tracker's status decides, as on the page; a scan refines it within what the status covers, and
  // a status the map does not know leaves the newest staged scan.
  // In Transit on the order data alone rests on the row Shouwu writes two hours after it, before
  // anyone has the parcel, so the order data's stage stands.
  const ordered = summary === 'in_transit' && events.every((event) => event.stage === 'registered');
  const refined = summary && scanned && (ordered || REFINES[summary]?.has(scanned.stage!)) ? scanned : undefined;
  const stage = (refined?.stage ?? summary ?? scanned?.stage) as Stage | undefined;
  const source = refined?.stage_source ?? (summary ? 'carrier_map' : scanned?.stage_source);
  const destination = country ? { destination_country: country } : {};
  if (!events.length) {
    if (ahead) {
      throw new NoHistoryError(PROVIDER, 'Shouwu lists only the rows an agent’s timer wrote', {
        reason: 'written_ahead', writtenAhead: ahead.written_ahead, plannedEvents: ahead.planned_events });
    }
    if (!summary) throw new NoHistoryError(PROVIDER);
    // A parcel can have its status before its first scan.
    return {
      status: languageStageStatus(summary),
      current_stage: summary,
      current_stage_source: 'carrier_map',
      provider_code: code,
      last_status_text: shouwuStatusLabel(code) ?? null,
      last_update: null,
      expected_delivery: null,
      ...destination,
      summary_only: true,
      events: [],
    };
  }
  const newest = events[0]!;
  const leftAt = stage === 'delivered' ? hualeiLeftAt(events.find((event) => event.stage === 'delivered')?.description) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    last_update_local: newest.local_time!,
    expected_delivery: null,
    ...destination,
    ...(events.some((event) => COLIS_PRIVE.test(event.description ?? '')) ? { delivery_carrier: 'colis-prive' } : {}),
    ...(leftAt ? { delivery_note: leftAt } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
    ...(ahead ?? {}),
  };
}
