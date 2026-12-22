/**
 * USPS's round as feeds that relay its scans word it: the delivery it promises, and one round read once.
 */
import type { CarrierEvent, CarrierResult } from './index.js';
import { clocks } from './registration.js';
import { comparablePlace } from './repeats.js';

// "Out for Delivery, Expected Delivery by 7:40pm", or Between two clocks.
const ROUND = /\bOut for Delivery, Expected Delivery (?:by (\d{1,2}:\d{2} ?[ap]m)|Between (\d{1,2}:\d{2} ?[ap]m) and (\d{1,2}:\d{2} ?[ap]m))$/i;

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

// A wall clock's own day, or an instant's at an offset the United States keep: another offset is not the round's own clock.
const AMERICAN = /^\d{4}-\d{2}-\d{2}T.*-(?:0[4-9]|10):00$/;

/**
 * An answer with each USPS round once and, when the parcel is still on it, the delivery it promises. A line that asked
 * USPS several times lists the round with each promise it had and without any, at one minute: the first listed with a
 * promise stays. An answer that gives its own estimate keeps it.
 */
export function readUspsRounds(result: CarrierResult): CarrierResult {
  if (!result.events?.some((event) => PROMISED.test(words(event)))) return result;
  const listed = result.events;
  const at = clocks(listed);
  const events = listed.filter((event, index) => at[index] === null || !listed.some((other, place) => at[place] === at[index] && place !== index
    && sameUspsRound(event, other) && (PROMISED.test(words(other)) && (!PROMISED.test(words(event)) || place < index))));
  const newest = Math.max(...at.map((clock) => clock ?? -Infinity));
  const last = listed.filter((_, index) => at[index] === newest);
  const round = last.find((event) => PROMISED.test(words(event)));
  const clock = round?.local_time ?? (AMERICAN.test(round?.time ?? '') ? round!.time! : '');
  const promised = round && result.expected_delivery == null && !result.expected_delivery_withdrawn
    && last.every((event) => event === round || sameUspsRound(event, round)) ? uspsRoundDelivery(words(round), clock.slice(0, 10)) : null;
  return events.length === listed.length && !promised ? result : { ...result, events, ...(promised ? { expected_delivery: promised } : {}) };
}
