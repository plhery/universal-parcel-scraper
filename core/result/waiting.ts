/**
 * Where a parcel waits for its recipient, or was collected, and the last day to collect it, as its own scans say, for an
 * answer that names neither: a line that relays another carrier's scans passes on the sentence without the field.
 */
import { DateTime } from 'luxon';
import { broughtToAddress } from '../status/deliveredTo.js';
import { calendarDay, firstOccurrence } from '../time/index.js';
import type { CarrierEvent, CarrierResult } from './index.js';
import { collectBy } from './pickup.js';
import { clocks } from './registration.js';

/** Reads the point a scan's description or place names, its address on the lines after its name, or '' for none. */
export type PointReader = (description: string, place: string) => string;

const inLines = (...parts: (string | undefined)[]): string => parts.map((part) => part?.trim()).filter(Boolean).join('\n');

// iMile's, passed on by JS Express: "The parcel has been delivered to 【<point>】. Please collect your parcel promptly at
// 【<address>】 using your pickup code"; the point's name can be missing.
const DELIVERED_TO = /\bthe parcel has been delivered to 【([^【】]{0,120})】\. ?please collect your parcel promptly at 【([^【】]{0,200})】/i;
// Yanwen's: "Arrived at pickup location->Name:<point>,CityName:<town>,StreetName:<street>,HouseNumber:<number>,…".
const FIELDS = /^arrived at pickup location->name:([^,]{0,120}),cityname:([^,]{0,80}),streetname:([^,]{0,120}),housenumber:([^,]{0,20}),/i;
/** Sentences that name the point, or give its address, in their first group. */
const NAMED = [
  // DHL's: "The shipment is available for pickup at retail outlet <address>"; "from the retail outlet as of now" names none.
  /^the shipment is available for pick-?up (?:at|from) retail outlet (\S.{0,160}?)\.?$/i,
  // PostNord's and Bring's: "The parcel has arrived at <shop>."
  /^The parcel has arrived at (\p{Lu}.{1,120}?)\.$/u,
  // Australia Post's: "Awaiting collection at <town> Post Office Parcel Locker"; a service hub is a depot.
  /^awaiting collection at (\S.{0,80}? (?:post office|post shop|lpo|parcel lockers?))$/i,
  // Cargus's, Speedaf's, PostNet's, Venipak's and Israel Post's.
  /^awaiting consignee collection from (\S.{1,160})$/i,
  /\byour parcel arrived at 【?([^【】]{1,120}?)】?\. ?please come to collect\b/i,
  /^ready for collection \(received at (postnet - [^()]{1,120})\)$/i,
  /^delivered to pickup point, venipak locker, (\S.{1,160})$/i,
  // Correios', in the comment SkyPostal keeps beside its own words: "AVAILABLE FOR PICKUP (Objeto aguardando … <address>)".
  /\bobjeto aguardando retirada no endereço indicado:? ([\p{L}\d][^()]{4,160}?)\)?$/iu,
  /^(סניף .{1,120}?) - נשלח מסרון/u,
  // JD's "您的快件已到达【<point>】，联系电话：…，请凭取件码及时取件" and China Post's "您的快件已派送至【<point>】，自提点…".
  /已到达【([^【】]{1,120})】[，,][^。；;]{0,60}请凭取件码/u, /已派送至【([^【】]{1,120})】[，,]自提点/u,
  // JD's "您的快件已送达至【<point>】，快递员…", which names a person or a place at the door too, and its reminder
  // "您的快件已在【<point>】存放超24小时，请凭取件码尽快取件".
  /已送达至【([^【】]{0,120}(?:驿站|代收|自提|快递柜|智能柜|丰巢|服务站|便利店|超市)[^【】]{0,80})】/u, /已在【([^【】]{1,120})】存放超/u,
];

// Budbee's token in Finland, passed on by YunExpress and SXW Express with the locker's street as the scan's place.
const IN_LOCKER = /^(?:delivered_to_locker|delivered to the parcel locker)$/i;
const STREET = /^\p{L}[^,]{1,80} \d{1,4}(?: ?\p{L})?$/u;
/** The street of the locker a scan's token puts the parcel in, or ''. */
const lockerStreet: PointReader = (description, place) => (IN_LOCKER.test(description) && STREET.test(place) ? place : '');

function namedPoint(description: string): string {
  const [, point, address] = DELIVERED_TO.exec(description) ?? [];
  if (point || address) return inLines(point, address);
  const [, name, town, street, house] = FIELDS.exec(description) ?? [];
  if (name) return inLines(name, [[street, house].map((part) => part?.trim()).filter(Boolean).join(' '), town?.trim()].filter(Boolean).join(', '));
  return NAMED.map((pattern) => pattern.exec(description)?.[1]?.trim()).find(Boolean) ?? '';
}

// The days a notice gives from its own scan. Mondial Relay's countdown, written once, when the parcel arrives, in its
// languages; La Poste's "Il y sera conservé pendant 15 jours calendaires"; InPost's for a parcel at a shop.
const DAYS = [
  /^(\d{1,2}) (?:days? left to pick up the parcel from|jours? restants? pour retirer le colis|d[ií]as? restantes? para retirar el paquete)\b/i,
  /^dispõe de (\d{1,2}) dias? para levantar a sua encomenda\b/i,
  /\b(?:conservé pendant|pendant un délai de) (\d{1,2}) jours calendaires\b/i,
  /\bplease collect your parcel from the inpost point within (\d{1,2}) days\b/i,
];
// The hours a locker keeps it: "Die Sendung liegt in der Hermes Box max. 72 Stunden zur Abholung bereit", InPost's "You
// still have 12 hours to collect the parcel from the parcel machine".
const HOURS = [/\bin der hermes box max\. (\d{1,3}) stunden zur abholung\b/i, /\byou still have (\d{1,3}) hours to collect the parcel from the parcel machine\b/i];
// "Kept at the branch until and including May 20th".
const UNTIL = /^kept at the branch until and including ([a-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?\b/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** The clock of the carriers that write these notices, for a scan passed on in another zone. */
const ZONE = 'Europe/Paris';

/** The calendar day `days` after a scan's own, in Paris, or null for a scan without a day. */
export function daysAfterScan(event: CarrierEvent, days: number): string | null {
  const at = event.time ? DateTime.fromISO(event.time, { setZone: true }).setZone(ZONE) : firstOccurrence(DateTime.fromISO(event.local_time ?? '', { zone: ZONE }));
  return at.isValid ? at.plus({ days }).toISODate() : null;
}

/** The last day, or the last moment, a waiting scan's words give to collect the parcel, or null. */
function lastDay(event: CarrierEvent): string | null {
  const words = (event.description ?? '').trim().replace(/\s+/g, ' ');
  const counted = (patterns: readonly RegExp[]) => Number(patterns.map((pattern) => pattern.exec(words)?.[1]).find(Boolean) ?? 0);
  const days = counted(DAYS);
  if (days) return daysAfterScan(event, days);
  const hours = counted(HOURS);
  if (hours) {
    const at = event.time ? DateTime.fromISO(event.time, { setZone: true }) : null;
    return at?.isValid ? at.plus({ hours }).toISO({ suppressMilliseconds: true }) : null;
  }
  const [, month, day] = UNTIL.exec(words) ?? [];
  const scanned = month ? daysAfterScan(event, 0) : null;
  if (!month || !scanned) return null;
  const year = Number(scanned.slice(0, 4));
  return [year, year + 1].map((ofScan) => calendarDay(ofScan, MONTHS.indexOf(month.toLowerCase()) + 1, Number(day)))
    .find((date) => date !== null && date >= scanned) ?? null;
}

/**
 * A waiting parcel's answer with the point its newest naming scan gives and the last day its notices give, the earliest
 * where they differ, unless the answer has its own. Only the scans since the parcel last moved count. One collected
 * right after such scans has the point alone: not one its delivery puts at an address, nor a place where it was not delivered. `readers` read what carriers that name their points in a form of their own write.
 */
export function readWaiting(result: CarrierResult, readers: readonly PointReader[] = []): CarrierResult {
  const collected = result.current_stage === 'delivered';
  if (collected ? result.pickup_point : result.current_stage !== 'ready_for_pickup' || (result.pickup_point && result.pickup_deadline)) return result;
  const listed = result.events ?? [];
  // By clock where every scan has one, else as listed: an adapter lists its newest scan first.
  const at = clocks(listed);
  const newestFirst = at.includes(null) ? listed
    : listed.map((event, index) => ({ event, at: at[index]! })).sort((a, b) => b.at - a.at).map(({ event }) => event);
  let point = '', waited = false, delivered = false;
  const deliveredAt: string[] = [];
  const days: string[] = [];
  for (const event of newestFirst) {
    const unread = !event.stage || event.stage_source === 'none';
    // A scan nothing reads may be the round that brought a delivered parcel to the door.
    if (delivered && unread) break;
    if (event.stage === 'pending') continue;
    if (unread) {
      if (collected) break;
      continue;
    }
    if (collected && event.stage === 'delivered' && !waited) {
      if (broughtToAddress(event.description)) break;
      delivered = true;
      if (event.location) deliveredAt.push(event.location);
      continue;
    }
    if (event.stage !== 'ready_for_pickup') break;
    waited = true;
    const elsewhere = deliveredAt.length && !deliveredAt.includes(event.location ?? '');
    const words = [(event.description ?? '').trim(), elsewhere ? '' : (event.location ?? '').trim()] as const;
    point ||= [namedPoint, ...readers, lockerStreet].map((read) => read(...words)).find(Boolean) ?? '';
    const day = collected ? null : lastDay(event);
    if (day) days.push(day);
  }
  const deadline = days.sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  const own = result.pickup_deadline ? {} : collectBy(result.current_stage, deadline);
  if ((result.pickup_point || !point) && !own.pickup_deadline) return result;
  return { ...result, ...(point && !result.pickup_point ? { pickup_point: point } : {}), ...own };
}
