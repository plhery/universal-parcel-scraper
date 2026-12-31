/**
 * The delivery day a courier books in a scan's own words, as a line that relays its scans passes it on beside no
 * estimate, or beside an older one.
 */
import { returnState } from '../status/returnState.js';
import { calendarDay } from '../time/day.js';
import type { CarrierEvent, CarrierResult } from './index.js';
import { clocks } from './registration.js';

// iMile's day for the next round, "Shipment is scheduled to [2026-05-20].", also relayed as "Scheduled to <2026-05-20> ."
// or bare, and its new day after a missed delivery, "NDR re-delivery audit confirmed,appointment date [2026-05-20]"; JS
// Express's sea line's day for the delivery, "预计派送时间为：2026-05-20，具体以实际派送时间为准。"; JD's new round agreed with the
// recipient, "已与收件人约定新的派送时间（2026-05-20 20:00），待再次派送", and its next one after an address closed for a
// holiday, "收件人地址休假停止办公，预计下次派送时间：2026-05-20 17:00".
const BOOKED = /^(?:[^:]{1,120}: )?(?:shipment is )?scheduled to ?[[<]?(\d{4})-(\d{2})-(\d{2})[\]>]? ?\.?$|\bre-?delivery audit confirmed ?, ?appointment date \[(\d{4})-(\d{2})-(\d{2})\],?$|^预计派送时间为 ?[：:] ?(\d{4})-(\d{2})-(\d{2})(?!\d)|^已与收件人约定(?:新|好|了)?的派送时间 ?[（(](\d{4})-(\d{2})-(\d{2})(?!\d)|^收件人地址休假停止[办辦]公[，,] ?预计下次派送时间 ?[：:] ?(\d{4})-(\d{2})-(\d{2})(?!\d)/iu;
// Day first: DPD's estimate, "Your parcel is estimated to be delivered on: Wednesday, 20.05.2026", and the day a recipient
// asked DHL for, "The preferred day delivery on 20.05.2026 was ordered by Recipient..".
const DAY_FIRST = /^your parcel is estimated to be delivered on: ?(?:[a-z]+, ?)?(\d{2})\.(\d{2})\.(\d{4})\.?$|\bpreferred day delivery on (\d{2})\.(\d{2})\.(\d{4}) was ordered by\b/i;
// Month first: GEODIS's day as a provider writes it, "Scheduled delivery. Estimated delivery date: 05/20/2026" and "On
// delivery. Scheduled delivery date: 05/20/2026".
const MONTH_FIRST = /^(?:scheduled delivery\. estimated|on delivery\. scheduled) delivery date: (\d{2})\/(\d{2})\/(\d{4})\.?$/i;
// SpeedX's, at the end of the attempt it follows: "… Redelivery is Scheduled on May 20, 2026"; FedEx's, "Delivery option
// requested, Appointment Date May 20, 2026 and Time 04:00 PM Set".
const NAMED_MONTH = /\bredelivery is scheduled on ([a-z]{3})[a-z]* (\d{1,2}), (\d{4})\.?$|\bappointment date ([a-z]{3})[a-z]* (\d{1,2}), (\d{4}) and time \d{1,2}:\d{2} ?[ap]m set$/i;
// Without a year: China Post's notice of the day before, "邮件于5月20日投递", and Deppon's "预计5月20日为您派送，…".
const YEARLESS = /^邮件于(\d{1,2})月(\d{1,2})日投递$|^预计(\d{1,2})月(\d{1,2})日为您派送(?:[，,。]|$)/u;
// Chronopost's, written after the delivery depot's Saturday sort and passed on by La Poste and DPD: from Friday to Sunday
// "lundi prochain" can only be the coming Monday, earlier in the week it could be a week later.
const NEXT_MONDAY = /^livraison prévue lundi prochain\.?$/i;
const FRIDAY = 5;
const DAY_MS = 86_400_000;
const MONTH_MS = 31 * DAY_MS;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** The coming Monday for a scan of `scanned`, a Friday, Saturday or Sunday, else null. */
function comingMonday(scanned: string): string | null {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(scanned) ? Date.parse(scanned) : Number.NaN;
  const weekday = Number.isNaN(day) ? 0 : new Date(day).getUTCDay() || 7;
  return weekday >= FRIDAY ? new Date(day + (8 - weekday) * DAY_MS).toISOString().slice(0, 10) : null;
}

/** The delivery day a scan's words book, or null. A day without a year is one within the month after the scan's, `scanned`. */
export function bookedDeliveryDay(description: string, scanned = ''): string | null {
  const words = description.trim().replace(/\s+/g, ' ');
  if (NEXT_MONDAY.test(words)) return comingMonday(scanned);
  const found = (pattern: RegExp) => (pattern.exec(words) ?? []).slice(1).filter(Boolean);
  const [year, month, day] = found(BOOKED);
  if (year) return calendarDay(Number(year), Number(month), Number(day));
  const [date, inMonth, ofYear] = found(DAY_FIRST);
  if (date) return calendarDay(Number(ofYear), Number(inMonth), Number(date));
  const [named, onDay, thatYear] = found(MONTH_FIRST);
  if (named) return calendarDay(Number(thatYear), Number(named), Number(onDay));
  const [ofMonth, dated] = found(YEARLESS);
  if (ofMonth) {
    const from = Number(scanned.slice(0, 4));
    const ahead = (date: string | null) => date !== null && date >= scanned && Date.parse(date) - Date.parse(scanned) <= MONTH_MS;
    return from ? [from, from + 1].map((ofScan) => calendarDay(ofScan, Number(ofMonth), Number(dated))).find(ahead) ?? null : null;
  }
  const [name, on, inYear] = found(NAMED_MONTH);
  return name ? calendarDay(Number(inYear), MONTHS.indexOf(name.toLowerCase()) + 1, Number(on)) : null;
}

/** Scans after which a booked day no longer stands: a failed attempt, a problem, the pickup point, the end. */
const SPENT: ReadonlySet<string> = new Set(['failed_attempt', 'exception', 'ready_for_pickup', 'delivered', 'returned']);

/**
 * An answer with the day its newest booking names as the expected delivery, unless that is on the way back, while no
 * failed attempt, problem or end has come since, no round went out on an earlier day, and the day is not before the
 * newest scan's. An estimate of the answer's own stays, unless its day is before the booked one and had come when the
 * day was booked, or has passed.
 */
export function readBookedDay(result: CarrierResult): CarrierResult {
  if (result.expected_delivery_withdrawn || !result.events?.some((event) => bookedDeliveryDay(event.description ?? '', clockDay(event)))) return result;
  if (result.current_stage === 'delivered' || result.current_stage === 'returned') return result;
  // By clock where every scan has one, else as listed: an adapter lists its newest scan first.
  const at = clocks(result.events);
  const newestFirst = at.includes(null) ? result.events
    : result.events.map((event, index) => ({ event, at: at[index]! })).sort((a, b) => b.at - a.at).map(({ event }) => event);
  const newest = clockDay(newestFirst[0]!);
  const own = result.expected_delivery?.slice(0, 10);
  let round = '';
  for (const [index, event] of newestFirst.entries()) {
    const day = bookedDeliveryDay(event.description ?? '', clockDay(event));
    if (day) {
      if (event.provider_leg === 'return' || day < newest || (round && round < day)) return result;
      // A round booked once the parcel has turned back, as after a refusal, is the sender's.
      if (newestFirst.slice(index).map(returnState).find(Boolean) === 'under_way') return result;
      if (own && (own >= day || (own > clockDay(event) && own >= newest))) return result;
      const booked = { ...result, expected_delivery: day };
      delete booked.expected_delivery_from;
      return booked;
    }
    if (!event.stage || event.stage_source === 'none') continue;
    if (SPENT.has(event.stage)) return result;
    if (event.stage === 'out_for_delivery') round ||= clockDay(event);
  }
  return result;
}

const clockDay = (event: CarrierEvent): string => String(event.time ?? event.local_time ?? '').slice(0, 10);
