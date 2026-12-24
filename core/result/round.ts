/**
 * A courier's round as feeds that relay its scans word it: the delivery it promises, and one USPS round, or one USPS
 * transit step, read once.
 */
import { DateTime } from 'luxon';
import type { CarrierEvent, CarrierResult } from './index.js';
import { clocks } from './registration.js';
import { comparablePlace } from './repeats.js';

// "Out for Delivery, Expected Delivery by 7:40pm", or Between two clocks, which a relay may follow with the town, ",
// SAMPLETON, CA 95945", or USPS's longer sentence, " -> Your item is out for delivery on …".
const ROUND = /\bOut for Delivery, Expected Delivery (?:by (\d{1,2}:\d{2} ?[ap]m)|Between (\d{1,2}:\d{2} ?[ap]m) and (\d{1,2}:\d{2} ?[ap]m))(?=$|, | ?->)/i;

/** A 12-hour clock as "HH:MM", or null. */
function clock24(text: string): string | null {
  const match = /^(\d{1,2}):(\d{2}) ?([ap]m)$/i.exec(text);
  const hour = Number(match?.[1]);
  if (!match || hour < 1 || hour > 12 || Number(match[2]) > 59) return null;
  return `${String((hour % 12) + (match[3]!.toLowerCase() === 'pm' ? 12 : 0)).padStart(2, '0')}:${match[2]}`;
}

/**
 * The delivery a relayed round promises on `day`, its scan's day on the destination's clock: the
 * day for "by" a time, as USPS's own estimate is read, and the slot for "Between" two clocks.
 */
export function uspsRoundDelivery(description: string, day: string): string | null {
  const match = ROUND.exec(description);
  if (!match || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  if (match[1]) return clock24(match[1]) ? day : null;
  const from = clock24(match[2]!);
  const to = clock24(match[3]!);
  return from && to && from < to ? `${day} ${from}–${to}` : day;
}

// The same round with its promise, which USPS rewrites while the parcel is out, or without, as it reads once delivered.
const PROMISED = /^out for delivery, expected delivery (?:by|between)\b/i;
const ROUND_ALONE = /^out for delivery\.?$/i;
type Scan = Pick<CarrierEvent, 'description' | 'location'>;
const words = (scan: Scan): string => scan.description?.trim() ?? '';
const town = (scan: Scan): string => comparablePlace(scan.location?.split(',')[0]);

/** Whether two scans of one instant are one USPS round: one with a promise, the other with another promise or none, in one town. */
export function sameUspsRound(left: Scan, right: Scan): boolean {
  const [first, second] = [words(left), words(right)];
  return (PROMISED.test(first) ? PROMISED.test(second) || ROUND_ALONE.test(second) : ROUND_ALONE.test(first) && PROMISED.test(second))
    && (!town(left) || !town(right) || town(left) === town(right));
}

// The step between two facilities with USPS's forecast, "In Transit, Arriving On Time" or "In Transit to Next Facility,
// Arriving Late", which the parcel's newest scan has, or without, as USPS rewrites it once a later scan comes.
const FORECAST = /^in transit(?: to next facility)?, arriving (?:on time|late)[,.]?$/i;
const STEP_ALONE = /^in transit to next facility[,.]?$/i;

/** Whether two scans of one instant are one USPS transit step: one with a forecast, the other with another forecast or none, in one town. */
export function sameUspsTransit(left: Scan, right: Scan): boolean {
  const [first, second] = [words(left), words(right)];
  return (FORECAST.test(first) ? FORECAST.test(second) || STEP_ALONE.test(second) : STEP_ALONE.test(first) && FORECAST.test(second))
    && (!town(left) || !town(right) || town(left) === town(right));
}

/**
 * The transit steps a line lists twice at one instant, having asked USPS before and after a later scan came, once: the
 * newest scan with its forecast, an earlier one without.
 */
function readUspsTransit(result: CarrierResult): CarrierResult {
  const listed = result.events ?? [];
  if (!listed.some((event) => FORECAST.test(words(event)))) return result;
  const at = clocks(listed);
  const newest = Math.max(...at.map((clock) => clock ?? -Infinity));
  const events = listed.filter((event, index) => {
    if (at[index] === null) return true;
    const step = listed.filter((other, place) => place === index || (at[place] === at[index] && sameUspsTransit(event, other)));
    return step.length === 1 || event === (step.find((other) => FORECAST.test(words(other)) === (at[index] === newest)) ?? step[0]);
  });
  return events.length === listed.length ? result : { ...result, events };
}

// An instant at an offset the United States keep is on the round's own clock.
const AMERICAN = /^\d{4}-\d{2}-\d{2}T.*-(?:0[4-9]|10):00$/;

/**
 * The day of a USPS round's scan where the round is: a wall clock's own, or an instant's. An instant at an offset of
 * another country, as a line that writes USPS's rows on Beijing's clock gives it, is read in the middle zone, which has a
 * morning of either coast on its own day. Read there outside the hours rounds go out, it is no true instant: no day.
 */
function uspsRoundDay(round: CarrierEvent): string {
  if (round.local_time) return round.local_time.slice(0, 10);
  if (!round.time || AMERICAN.test(round.time)) return (round.time ?? '').slice(0, 10);
  const central = DateTime.fromISO(round.time, { setZone: true }).setZone('America/Chicago');
  return central.isValid && central.hour >= 4 && central.hour < 16 ? central.toISODate() : '';
}

/**
 * An answer with each USPS transit step and round once and, when the parcel is still on the round, the delivery it
 * promises. A line that asked USPS several times lists the round with each promise it had and without any, at one minute:
 * the first listed with a promise stays. An answer that gives its own estimate keeps it.
 */
export function readUspsRounds(answer: CarrierResult): CarrierResult {
  const result = readUspsTransit(answer);
  if (!result.events?.some((event) => PROMISED.test(words(event)))) return result;
  const listed = result.events;
  const at = clocks(listed);
  const events = listed.filter((event, index) => at[index] === null || !listed.some((other, place) => at[place] === at[index] && place !== index
    && sameUspsRound(event, other) && (PROMISED.test(words(other)) && (!PROMISED.test(words(event)) || place < index))));
  const newest = Math.max(...at.map((clock) => clock ?? -Infinity));
  const last = listed.filter((_, index) => at[index] === newest);
  const round = last.find((event) => PROMISED.test(words(event)));
  const promised = round && result.expected_delivery == null && !result.expected_delivery_withdrawn
    && last.every((event) => event === round || sameUspsRound(event, round)) ? uspsRoundDelivery(words(round), uspsRoundDay(round)) : null;
  return events.length === listed.length && !promised ? result : { ...result, events, ...(promised ? { expected_delivery: promised } : {}) };
}

// The hours other couriers' rounds name, with a zone that keeps the scan's day on the round's clock: InPost's and Yodel's
// "Your parcel is with one of our drivers for delivery (due between 12:52 - 14:52)" and Evri's "Your local courier will
// deliver your parcel between 14:00 and 16:00 today" in the United Kingdom, Straightship's "Package will be delivered
// before 9:00pm (Sampleton, ON)" in Canada, whose middle zone has a daytime scan of either coast on its own day.
const HOURS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^your parcel is with one of our drivers for delivery \(due between (\d{1,2}:\d{2}) ?- ?(\d{1,2}:\d{2})\)$/i, 'Europe/London'],
  [/^(?:we're sorry we've had to reschedule your delivery\. )?your (?:local )?courier (?:will|now estimates they'll|estimates they'll)(?: now)? deliver (?:your parcel )?between (\d{1,2}:\d{2}) and (\d{1,2}:\d{2}) today(?:\.|$)/i, 'Europe/London'],
  [/^package will be delivered before (\d{1,2}:\d{2} ?[ap]m)(?: \(.*\))?$/i, 'America/Winnipeg'],
];

/**
 * An answer whose newest scan is a round that names its hours, with them as the expected delivery on that scan's day. An
 * estimate of its own stays, and a scan later than the hours it names is dated on another clock. A scan of the round's
 * own second counts unless the answer lists it before the round, as InPost's receipt at the depot that sends the driver out.
 */
export function readRoundHours(result: CarrierResult): CarrierResult {
  if (result.expected_delivery != null || result.expected_delivery_withdrawn || !result.events) return result;
  const at = clocks(result.events);
  const newest = Math.max(...at.map((clock) => clock ?? -Infinity));
  const last = result.events.filter((_, index) => at[index] === newest);
  for (const [pattern, zone] of HOURS) {
    const round = last.find((event) => event.stage === 'out_for_delivery' && pattern.test(words(event)));
    if (!round) continue;
    if (last.some((event) => event.stage !== 'out_for_delivery' && !(event.tie_order! < round.tie_order!))) return result;
    const [first, second] = pattern.exec(words(round))!.slice(1).map((hour) => clock24(hour) ?? hour.padStart(5, '0'));
    const scanned = round.time ? DateTime.fromISO(round.time).setZone(zone) : DateTime.fromISO(round.local_time ?? '');
    const until = second ?? first!;
    if (!scanned.isValid || scanned.toFormat('HH:mm') > until || (second && first! >= second)) return result;
    return { ...result, expected_delivery: `${scanned.toISODate()} ${second ? `${first}–${second}` : until}` };
  }
  return result;
}
