import { DateTime } from 'luxon';
import { returnedTrackingNumber } from '../../core/detection/returned.js';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { normalizeTrackingNumber, parseTrackingInput } from '../../core/detection/index.js';
import { isPolonezReference } from '../../core/detection/polonez.js';
import { IndeterminateError, InvalidInputError, MaintenanceError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectBy } from '../../core/result/pickup.js';
import { pointTimeZone } from '../../core/result/pickupHours.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { waitingReason } from '../../core/result/waitingReason.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { calendarDay, countryCode } from '../../core/time/index.js';
import { clean, cleanScalar, textFromHtml } from '../../core/transport/index.js';
import { xmlDocument, type XmlNode } from '../../core/transport/xml.js';
import { isRecord } from '../../core/types.js';
import { meestHours } from './hours.js';
import { CODE, codelessStage, meestStage, RETURN_START } from './status.js';

export const PROVIDER = 'Meest';
/**
 * The portal's result code for a lookup its backend could not run, "Помилка підключення" (connection error). It
 * comes for every number at once while Meest's system is unreachable: the service is down, whatever the number.
 */
export const MEEST_PORTAL_DOWN = '100';
// A long history is some tens of kilobytes.
export const MEEST_MAX_BYTES = 1_000_000;

const MAX_ROWS = 500;
const MAX_EVENTS = 200;
// The tracker's clock, a wall time without an offset: "2026-01-10 19:27:14".
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
// The page drops these two clocks as a day without a time.
const DAY_ONLY = new Set(['00:00:00', '00:00:01']);
// The page hides delivery attempts that could not confirm the recipient's details.
const HIDDEN_CODE = '1628';
// A parcel's registration with Meest.
const REGISTERED = '100';
// A reminder that the parcel still waits, which seldom names the branch again.
const REMINDER = '1220';
// A partner feed's note of the final-mile carrier: "Delivery by BOXNOW with barcode 0000000000".
const PARTNER = /\b(?:to be delivered to|delivery by)\s+([A-Za-z][A-Za-z0-9 .&'-]{1,40}?)(?:\s+with barcode\s+([A-Z0-9]{4,40}))?\s*\.?$/i;

// A partner feed's note of the number a local carrier it doesn't name gave the parcel: "Arrived at local HUB. Local tracking 00000000".
const LOCAL_NUMBER = /\blocal tracking\s+([A-Z0-9]{6,40})\s*\.?$/i;
// The ids of parcels without a record of their own, 0x00 to 0x05 and zeros, which the page passes over.
const SHARED_ID = /^0x0[0-5]0{30}$/;
// The page's label for a sender who is a private person.
const PRIVATE_SENDER = 'Приватна особа';
const MAX_WEIGHT_KG = 1000;
// Meest's own branches stand in Ukraine.
const BRANCH_ZONE = 'Europe/Kyiv';
/** The days a branch may still keep a parcel, by the details. */
const MAX_STORAGE_DAYS = 90;

/**
 * Meest's tracker looks up its own numbers, the numbers other posts and the
 * sender gave a parcel and its partners' references, of many shapes. It takes
 * letters and digits only.
 */
export function normalizeMeestNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (/^[A-Z0-9]{6,40}$/.test(number) && /\d/.test(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Meest tracks numbers of six to forty letters and digits');
}

function children(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter(child => child.name === name && !child.uri);
}

function one(node: XmlNode, name: string): XmlNode {
  const found = children(node, name);
  if (found.length !== 1) throw new SchemaError(PROVIDER, `Meest returned a reply without one ${name}`);
  return found[0]!;
}

/** A field's text. A field the row lacks, or one with markup inside, is no text. */
function field(row: XmlNode, name: string): string {
  const found = children(row, name);
  if (found.length > 1 || found[0]?.children.length) throw new SchemaError(PROVIDER, `Meest returned a scan with a malformed ${name}`);
  return found[0]?.text ?? '';
}

/** A field the page writes as HTML, its escaped tags as tags. */
const markup = (row: XmlNode, name: string): string => field(row, name).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');

/** The first of the fields that holds text, without its tags. */
function wording(row: XmlNode, ...names: string[]): string {
  for (const name of names) {
    const text = textFromHtml(markup(row, name), 300);
    if (text) return text;
  }
  return '';
}

/** A clock as a wall time, or a day when the page shows it without a time. The reply gives no offset. */
function wallClock(value: string): string | null {
  const match = CLOCK.exec(clean(value, 32));
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  if (!calendarDay(Number(year), Number(month), Number(day)) || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  const date = `${year}-${month}-${day}`;
  return DAY_ONLY.has(`${hour}:${minute}:${second}`) ? date : `${date}T${hour}:${minute}:${second}`;
}

interface Row {
  readonly index: number;
  readonly local: string;
  readonly code: string;
  readonly description: string;
  /** What the row adds to its wording: the branch that holds the parcel, or why it waits. */
  readonly detail: string;
  /** The shop or locker of a final-mile carrier the detail describes: its name, then its address. */
  readonly shop?: string;
  /** The opening hours of the shop or branch, as the row writes them, and the zone of its clock. */
  readonly hours?: { readonly text: string; readonly zone: string | null };
  /** The page of the carrier that takes the parcel on, which the detail links with its number there. */
  readonly partner?: { readonly carrier: string; readonly number: string };
  readonly location: string;
  /** The parcel's own numbers on the row: Meest's, the sender's and the label's. */
  readonly own: readonly string[];
  readonly transit: string;
  readonly destination: string;
  readonly hidden: boolean;
  /** A clock in UTC rather than on a wall. */
  readonly utc: boolean;
}

/** Ukrainian that the English fields of a sender's code-free rows spell in Latin letters, in the portal's own English. */
const TRANSLITERATED: ReadonlyMap<string, string> = new Map([
  ['Port-Reding', 'Port Reading'],
  ['SShA', 'USA'],
  ['VIDPRAVLENNYa Z VIDDILENNYa VYHIDNOGO OBMINU', 'Departure from outward office of exchange'],
]);
const english = (text: string): string => TRANSLITERATED.get(text) ?? text;

/** A row's detail message. One with an e-mail address holds the sender's contact details. */
function detailOf(item: XmlNode): string {
  const detail = english(wording(item, 'DetailMessages_EN', 'DetailMessages', 'DetailMessages_RU').replace(/^\*\s*/, ''));
  return /\p{L}/u.test(detail) && !detail.includes('@') ? detail : '';
}

/**
 * The shop a final-mile carrier leaves a parcel at, which the detail gives in lines: "00000, TOWN, STREET", the shop's
 * name, then "Open hours:" and its week.
 */
function shopOf(item: XmlNode): { point: string; hours?: Row['hours'] } | undefined {
  const lines = markup(item, 'DetailMessages_EN').split(/<br\s*\/?>/i).map(line => textFromHtml(line, 200)).filter(Boolean);
  const [address, name, hours, week] = lines;
  if (!address || !name || !/^open(?:ing)? hours\b/i.test(hours ?? '')) return undefined;
  const parts = /^([0-9][0-9 -]{2,8}[0-9]),\s*([^,]+),\s*(.+)$/.exec(address);
  const country = countryCode(field(item, 'CountryDel')) ?? countryCode(field(item, 'Country_EN'));
  return { point: [name, ...(parts ? [parts[3]!, `${parts[1]} ${parts[2]}`] : [address])].join('\n'),
    ...(week && lines.length === 4 ? { hours: { text: week, zone: pointTimeZone(country, parts?.[1]) } } : {}) };
}

/** The hours of Meest's own branch, which the row's note ends with: "Адреса: 00000, УКРАЇНА, …; Графік роботи: Пн-Нд 08:00-22:00." */
function branchHours(item: XmlNode): Row['hours'] {
  const notes = children(item, 'Status_Info');
  if (notes.length !== 1 || notes[0]!.children.length) return undefined;
  const note = textFromHtml(markup(item, 'Status_Info'), 1000);
  const text = /;\s*Графік роботи:\s*([^;]+)$/u.exec(note)?.[1];
  return text && /,\s*УКРАЇНА\s*,/u.test(note) ? { text, zone: BRANCH_ZONE } : undefined;
}

/** The carrier a detail hands the parcel to by a link to its tracking page: "Number 00000000000000 Tracking". */
function linkedPartner(item: XmlNode): Row['partner'] {
  const link = /\bhref="(https:\/\/[^"\s]{1,300})"/i.exec(markup(item, 'DetailMessages_EN') || markup(item, 'DetailMessages'))?.[1];
  const read = link ? parseTrackingInput(link) : null;
  return read?.source === 'link' && read.carrier && read.carrier !== 'meest' && read.trackingNumber
    ? { carrier: read.carrier, number: read.trackingNumber } : undefined;
}

// How long the branch keeps the parcel, at the end of that detail: "Department №0 Zhytomyr st. Synthetic, 1, . Keeping till 05.12".
const KEPT_UNTIL = /[\s,.]*(?<!\p{L})(?:keeping till|зберігання до|хранение до)\s+(\d{1,2})\.(\d{1,2})\.?\s*$/iu;

/** The branch a waiting parcel's row names and the last day it keeps it, the first such day from the row's own on. */
function branchOf(row: Row): { point: string; until?: string } {
  if (row.shop) return { point: row.shop };
  const kept = KEPT_UNTIL.exec(row.detail);
  if (!kept) return { point: row.detail };
  const from = row.local.slice(0, 10);
  const until = [0, 1].map(later => calendarDay(Number(from.slice(0, 4)) + later, Number(kept[2]), Number(kept[1])))
    .find(day => day && day >= from);
  return { point: row.detail.slice(0, kept.index).trim(), ...(until ? { until } : {}) };
}

function rowOf(item: XmlNode, index: number): Row {
  const local = wallClock(field(item, 'DateTimeAction'));
  const code = clean(field(item, 'StatusCode'), 8);
  const description = wording(item, 'ActionMessages_EN', 'ActionMessages', 'ActionMessages_RU');
  // An American sender's row comes without a code ("Shipped from New Jersey, USA") among Meest's coded rows, and is
  // read by its wording.
  if (!local || (code ? !CODE.test(code) : !description)) throw new SchemaError(PROVIDER, 'Meest returned a scan without its clock or code');
  const city = english(clean(field(item, 'City_EN'), 80)) || clean(field(item, 'City'), 80);
  const country = english(clean(field(item, 'Country_EN'), 80)) || clean(field(item, 'Country'), 80);
  const detail = detailOf(item);
  const shop = detail ? shopOf(item) : undefined;
  const hours = shop ? shop.hours : branchHours(item);
  const partner = linkedPartner(item);
  return {
    index,
    local,
    code,
    description,
    detail,
    ...(shop ? { shop: shop.point } : {}),
    ...(hours ? { hours } : {}),
    ...(partner ? { partner } : {}),
    location: [city, country].filter(Boolean).join(', '),
    own: ['ShipmentNumber', 'ShipmentNumberSender', 'Barcode'].map(name => returnedTrackingNumber(field(item, name))),
    transit: returnedTrackingNumber(field(item, 'ShipmentNumberTransit')),
    destination: clean(field(item, 'CountryDel'), 8),
    // The page hides these, and the Chinese consolidator's own registration before Meest's.
    hidden: code === HIDDEN_CODE || (clean(field(item, 'AgentCode'), 40) === 'MCHINA' && field(item, 'ActionMessages').trim() === 'Зареєстровано'),
    // A Chinese consolidation's registration that names only the country carries the clock AliExpress's
    // logistics gives its last-mile notice, in UTC; the rows after it keep China's wall clock.
    utc: code === REGISTERED && !city && country === 'CN' && local.includes('T'),
  };
}

function eventOf(row: Row): CarrierEvent {
  const stage = row.code ? meestStage(row.code) : codelessStage(row.description);
  const clock = row.utc ? { time: `${row.local}Z`, time_zone: 'UTC', time_zone_basis: 'carrier' } : { local_time: row.local };
  const description = row.description && row.detail ? `${row.description} (${row.detail})` : row.description || row.detail;
  return { ...clock, ...(description ? { description } : {}),
    ...(row.location ? { location: row.location } : {}), ...(row.code ? { provider_code: row.code } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
}

/** Marks a parcel's way back, a history newest first: its scans from the one that starts it are the return under way. */
function readReturn(events: readonly CarrierEvent[]): void {
  const start = events.map(event => RETURN_START.has(event.provider_code ?? '')).lastIndexOf(true);
  for (const event of events.slice(0, start + 1)) {
    Object.assign(event, { provider_leg: 'return', ...(event.stage ? { stage: returnLegStage(event.stage as Stage) } : {}) });
  }
}

/**
 * The carrier that takes the parcel on, newest first, and the number it gave the parcel: the one a detail links, or the
 * final-mile partner a partner feed names. A feed can give a local carrier's number without naming the carrier.
 */
function partnerOf(rows: readonly Row[], number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  for (const row of rows) {
    if (row.partner && row.partner.number !== number && !row.own.includes(row.partner.number)) {
      return { delivery_carrier: row.partner.carrier, delivery_tracking_number: row.partner.number };
    }
    const match = PARTNER.exec(row.description);
    const partner = match && carrierIdFromPartner(match[1]!.trim());
    if (!partner || partner === 'meest') continue;
    const reference = match[2] ?? row.transit;
    const theirs = /^[A-Z0-9]{4,40}$/.test(reference) && reference !== number && !row.own.includes(reference);
    return { delivery_carrier: partner, ...(theirs ? { delivery_tracking_number: reference } : {}) };
  }
  for (const row of rows) {
    const local = LOCAL_NUMBER.exec(row.description)?.[1]?.toUpperCase();
    if (local && /\d/.test(local) && local !== number && !row.own.includes(local)) return { delivery_tracking_number: local };
  }
  return {};
}

/** The destination country every row that names one gives. */
function destinationOf(rows: readonly Row[]): string | undefined {
  const named = new Set(rows.map(row => row.destination).filter(Boolean));
  const [country] = named;
  return named.size === 1 && /^[A-Z]{2}$/.test(country!) ? country : undefined;
}

/**
 * The XML reply of the tracker's `get.php?what=tracking` lookup: an `errors`
 * code (000 for a lookup that ran, 100 for a backend it could not reach) and a `result_table` with every row that
 * names the number, oldest first. An empty table is a number Meest does not
 * know, or one whose history it no longer keeps. Each row carries the
 * parcel's numbers, its clock, place, code, wording and detail in Ukrainian, English
 * and Russian; the detail of a parcel ready for pickup is the branch that holds
 * it and the last day it does, and its note the branch's hours. The destination country and final-mile partner a partner feed names are read too.
 */
export function parseMeest(xml: string, raw: string, readAt = new Date()): CarrierResult {
  const number = normalizeMeestNumber(raw);
  const root = xmlDocument(xml, MEEST_MAX_BYTES);
  if (!root || root.name !== 'return') throw new SchemaError(PROVIDER, 'Meest returned an unexpected tracking reply');
  const code = clean(one(one(root, 'errors'), 'code').text, 8);
  if (!/^\d{1,6}$/.test(code)) throw new SchemaError(PROVIDER, 'Meest returned a reply without its result code');
  if (code === MEEST_PORTAL_DOWN) throw new MaintenanceError(PROVIDER, "Meest's tracker could not reach its system");
  if (code !== '000') throw new IndeterminateError(PROVIDER, `Meest's tracker answered with error ${code}`);
  const table = one(root, 'result_table');
  const items = children(table, 'items');
  if (items.length !== table.children.length || items.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Meest returned an invalid tracking table');
  if (!items.length) throw new NotFoundError(PROVIDER);

  const rows = items.map(rowOf);
  // Rows without any code are another service's layout on the shared portal, Polonez's among them. A sender's
  // dispatch to Meest comes so too, alone until Meest's first scan.
  if (!rows.some(row => row.code) && (isPolonezReference(number) || !rows.some(row => codelessStage(row.description)))) throw new IndeterminateError(PROVIDER, 'The shared portal returned another service layout');
  // The tracker answers every row that names the number, a partner's reference included.
  if (!rows.every(row => row.own.includes(number) || row.transit === number)) {
    throw new SchemaError(PROVIDER, 'Meest answered for a different parcel');
  }
  // A number Meest notes only as a partner's or an earlier leg's reference
  // brings that partner's rows, not the parcel's history.
  if (!rows.some(row => row.own.includes(number))) {
    throw new IndeterminateError(PROVIDER, "Meest knows the number only as another carrier's reference");
  }
  const seen = new Set<string>();
  const shown = rows.filter(row => {
    if (row.hidden) return false;
    // Two feeds can report one scan twice.
    const identity = JSON.stringify([row.local, row.code, row.description, row.location]);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
  if (!shown.length) throw new NoHistoryError(PROVIDER);
  // Newest first; equal clocks keep the reverse of the reply's oldest-first order.
  shown.sort((left, right) => (left.local < right.local ? 1 : left.local > right.local ? -1 : right.index - left.index));
  const events = shown.map(eventOf);
  readReturn(events);
  const newest = events[0]!;
  const stage = newest.stage as Stage | undefined;
  const destination = destinationOf(rows);
  // The branch holds the parcel until the row after it hands it over.
  const waiting = shown.slice(stage === 'delivered' ? 1 : 0).find(row => row.detail || row.code !== REMINDER);
  const waited = waiting && events[shown.indexOf(waiting)]!.stage === 'ready_for_pickup' ? waiting : undefined;
  const branch = waited && branchOf(waited);
  const hours = stage === 'ready_for_pickup' && branch?.point && waited?.hours ? meestHours(waited.hours.text, waited.hours.zone, readAt) : null;

  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.description ?? null,
    last_update: newest.time ?? null,
    last_update_local: newest.local_time ?? null,
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(branch?.point ? { pickup_point: branch.point } : {}),
    ...(hours ? { pickup_hours: hours } : {}),
    ...collectBy(stage, branch?.until),
    // The row's own stage: on the way back each is a problem, and a branch's row tells the branch.
    ...waitingReason(meestStage(shown[0]!.code), shown[0]!.partner ? '' : shown[0]!.detail),
    ...partnerOf(shown, number),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

/**
 * The id under which the page asks for the shipment's details: the newest one of the reply that is the parcel's own. A
 * parcel Meest follows from a partner's feed alone has none.
 */
export function meestShipmentId(xml: string): string | null {
  const root = xmlDocument(xml, MEEST_MAX_BYTES);
  const ids = (root ? children(root, 'result_table') : []).flatMap(table => children(table, 'items'))
    .map(item => field(item, 'ShipmentIdRef').trim()).filter(id => /^0x[0-9a-f]{32}$/i.test(id) && !SHARED_ID.test(id));
  return ids.at(-1) ?? null;
}

/** The day of the details' estimate, in either form a date is written without doubt. */
function estimatedDay(value: string): string | undefined {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$/.exec(value) ?? [];
  const [, dayFirst, monthSecond, yearLast] = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value) ?? [];
  return calendarDay(Number(year ?? yearLast), Number(month ?? monthSecond), Number(day ?? dayFirst)) || undefined;
}

const IN_UKRAINE = /^(?:ukraine|україна)$/iu;
/** Whether two names can be of one branch: they are of two when each gives a number and the numbers differ. */
function sameBranch(left: string, right: string): boolean {
  const [one, other] = [left, right].map(name => /№\s*(\d+)/u.exec(name)?.[1]);
  return !one || !other || one === other;
}

/**
 * The shipment's details, the page's second reply (`tracking_info_n`): the weight, the sending company, the service, the
 * town the parcel goes to and, for a courier's delivery, its address, the estimate, Meest's own number for a parcel
 * asked by its sender's, and the branch a waiting parcel's scan does not name, its hours and the days it still keeps
 * the parcel. The recipient's name stands in the
 * reply but not on the page and is left out, as is their telephone number.
 */
export function withMeestDetails(result: CarrierResult, reply: unknown, raw: string, readAt = new Date()): CarrierResult {
  const number = normalizeMeestNumber(raw);
  if (!isRecord(reply)) return result;
  const numbers = [reply.parcel, reply.barcode].map(value => returnedTrackingNumber(cleanScalar(value, 64)));
  if (!numbers.includes(number)) return result;
  const weight = typeof reply.weight === 'number' && reply.weight > 0 && reply.weight <= MAX_WEIGHT_KG ? reply.weight : null;
  const sender = textFromHtml(reply.s_name, 120);
  const service = textFromHtml(reply.service, 80);
  const town = textFromHtml(reply.r_city, 80);
  const address = textFromHtml(reply.address, 200);
  // 0 is a branch, 1 the recipient's door and 2 a parcel locker.
  const courier = reply.service_id === 1;
  const street = courier && address ? address : '';
  const receiver = [street, street.includes(town) ? '' : town].filter(Boolean).join('\n');
  const own = numbers[1];
  const over = result.current_stage === 'delivered' || result.current_stage === 'returned';
  const estimate = over ? undefined : estimatedDay(textFromHtml(reply.pdd, 32));
  const branch = result.current_stage === 'ready_for_pickup' && !result.pickup_point && !courier
    ? [textFromHtml(reply.b_first, 120), textFromHtml(reply.b_second, 200)].filter(Boolean).join('\n') || address : '';
  // What the page shows of a branch's hours and of its last day, counted from today: both are the branch's the reply names.
  const point = result.pickup_point || branch;
  const theirs = result.current_stage === 'ready_for_pickup' && !courier && point && IN_UKRAINE.test(textFromHtml(reply.r_country, 40))
    && sameBranch(point, textFromHtml(reply.b_first, 120));
  const hours = theirs && !result.pickup_hours ? meestHours(textFromHtml(reply.branch_work_time, 300), BRANCH_ZONE, readAt) : null;
  const left = theirs && !result.pickup_deadline && Number.isInteger(reply.storage) ? reply.storage as number : 0;
  const until = left > 0 && left <= MAX_STORAGE_DAYS ? DateTime.fromJSDate(readAt, { zone: BRANCH_ZONE }).plus({ days: left }).toISODate() : null;
  return {
    ...result,
    ...(weight ? { weight_kg: weight } : {}),
    ...(sender && sender !== PRIVATE_SENDER ? { sender_name: sender } : {}),
    ...(service ? { service_name: service } : {}),
    ...(receiver ? { receiver_address: receiver } : {}),
    ...(own && own !== number ? { canonical_tracking_number: own } : {}),
    ...(estimate ? { expected_delivery: estimate } : over ? {} : unreadEstimates({ pdd: reply.pdd })),
    ...(branch ? { pickup_point: branch } : {}),
    ...(hours ? { pickup_hours: hours } : {}),
    ...(until ? { pickup_deadline: until } : {}),
  };
}
