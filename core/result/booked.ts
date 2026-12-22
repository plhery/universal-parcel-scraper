/**
 * The delivery day a courier books in a scan's own words, as a line that relays its scans passes it on beside no
 * estimate, or beside an older one.
 */
import { calendarDay } from '../time/index.js';
import type { CarrierEvent, CarrierResult } from './index.js';
import { clocks } from './registration.js';

// iMile's day for the next round, "Shipment is scheduled to [2026-05-20].", also relayed as "Scheduled to <2026-05-20> ."
// or bare, and its new day after a missed delivery, "NDR re-delivery audit confirmed,appointment date [2026-05-20]"; JS
// Express's sea line's day for the delivery, "预计派送时间为：2026-05-20，具体以实际派送时间为准。".
const BOOKED = /^(?:[^:]{1,120}: )?(?:shipment is )?scheduled to ?[[<]?(\d{4})-(\d{2})-(\d{2})[\]>]? ?\.?$|\bre-?delivery audit confirmed ?, ?appointment date \[(\d{4})-(\d{2})-(\d{2})\],?$|^预计派送时间为 ?[：:] ?(\d{4})-(\d{2})-(\d{2})(?!\d)/iu;
// SpeedX's, at the end of the attempt it follows: "… Redelivery is Scheduled on May 20, 2026".
const REDELIVERY = /\bredelivery is scheduled on ([a-z]{3})[a-z]* (\d{1,2}), (\d{4})\.?$/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** The delivery day a scan's words book, or null. */
export function bookedDeliveryDay(description: string): string | null {
  const words = description.trim().replace(/\s+/g, ' ');
  const [year, month, day] = (BOOKED.exec(words) ?? []).slice(1).filter(Boolean);
  if (year) return calendarDay(Number(year), Number(month), Number(day));
  const named = REDELIVERY.exec(words);
  return named ? calendarDay(Number(named[3]), MONTHS.indexOf(named[1]!.toLowerCase()) + 1, Number(named[2])) : null;
}

/** Scans after which a booked day no longer stands: a failed attempt, a problem, the pickup point, the end. */
const SPENT: ReadonlySet<string> = new Set(['failed_attempt', 'exception', 'ready_for_pickup', 'delivered', 'returned']);

/**
 * An answer with the day its newest booking names as the expected delivery, while no failed attempt, problem or end has
 * come since and the day is not before the newest scan's. An estimate of the answer's own stays, unless its day is
 * before the booked one.
 */
export function readBookedDay(result: CarrierResult): CarrierResult {
  if (result.expected_delivery_withdrawn || !result.events?.some((event) => bookedDeliveryDay(event.description ?? ''))) return result;
  if (result.current_stage === 'delivered' || result.current_stage === 'returned') return result;
  // By clock where every scan has one, else as listed: an adapter lists its newest scan first.
  const at = clocks(result.events);
  const newestFirst = at.includes(null) ? result.events
    : result.events.map((event, index) => ({ event, at: at[index]! })).sort((a, b) => b.at - a.at).map(({ event }) => event);
  for (const event of newestFirst) {
    const day = bookedDeliveryDay(event.description ?? '');
    if (day) {
      if (day < clockDay(newestFirst[0]!) || (result.expected_delivery && result.expected_delivery.slice(0, 10) >= day)) return result;
      const { expected_delivery_from: _opened, ...rest } = result;
      return { ...rest, expected_delivery: day };
    }
    if (event.stage && event.stage_source !== 'none' && SPENT.has(event.stage)) return result;
  }
  return result;
}

const clockDay = (event: CarrierEvent): string => String(event.time ?? event.local_time ?? '').slice(0, 10);
