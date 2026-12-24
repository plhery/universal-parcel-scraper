import { DateTime, FixedOffsetZone } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, firstOccurrence } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isSpeedafReturning, speedafStage } from './status.js';

export const PROVIDER = 'Speedaf';
// A long history is a few dozen kilobytes.
export const SPEEDAF_MAX_BYTES = 512 * 1024;
// Letters and digits with at least one digit. The tracker reads a lower-case number as unknown.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;
const WALL_CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const COUNTRY = /^[A-Z]{2}$/;
// The scans the page hides unless the waybill carries its exception flag.
const HIDDEN_ACTION = '-2';
// How the service words a refusal to answer more requests.
const THROTTLED = /too many|too frequent|frequently|rate limit|请求(?:过于)?频繁|访问(?:过于)?频繁/i;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** A number for Speedaf's tracker, in upper case; anything else is not one it issues. */
export function normalizeSpeedafNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Speedaf numbers are letters and digits');
  return number;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 500): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Speedaf returned an invalid ${key}`);
  return clean(value, maxLength);
}

// The courier's label comes last: the courier's name, and in some countries
// their phone, follow it. Some sites call the collecting courier "the
// pick-up". The wording keeps them; its stage is read without them.
const COURIER = /\s*[,，;；.]?\s*(?:the\s+)?(?:(?:pick-?up|delivery)\s+courier|courier|pick-?up)\s+is\b[\s\S]*$|\s*[,，;；]?\s*(?:收件员|派件员|快递员)[\s\S]*$/i;
// The English delivery scan opens with the clerk's name: "【name】in 【site】scanned for delivery".
const LEADING_CLERK = /^\s*【[^】]*】\s*in\s*(?=【)/i;
// The scanning clerk, in 【】 after their label inside the wording: the label
// and its brackets go.
const CLERK = /\s*[,，;；]?\s*(?:and\s+)?扫描员是\s*(?:【[^】]*】\s*)+/gi;
// Such a label left without its brackets goes with the clause it opens.
const CLERK_LABEL = /\s*[,，;；]?\s*扫描员[^,，;；]*/gi;
// The recipient who signed, in 【】 after their label or after it without
// brackets. The wording keeps them; its stage is read without them.
const RECIPIENT = /\s*[,，;；]?\s*(?:and\s+)?(?:received by|signed by|签收人是|签收人)\s*(?:【[^】]*】\s*)+/gi;
const RECIPIENT_LABEL = /\s*[,，;；]?\s*(?:received by|signed by|签收人)[\s\S]*$/i;
const SIGNER = /(?:received by|signed by|签收人是|签收人)\s*[:：]?\s*(?:【([^】]*)】|([^【】,，;；.。]+))/i;
// A run of nine or more digits, with spaces, brackets, dots or hyphens
// between them, as phone numbers are written; a date stays.
const PHONE = /(?<![A-Z\d])(?!\d{4}-\d{2}-\d{2}(?!\d))\+?\d(?:[\s().-]{0,2}\d){8,}(?![A-Z\d])/gi;

// The Chinese warehouses' rows open with labels in square brackets: the warehouse, then a department cut at a fixed
// length or the warehouse again, "[Guangzhou warehouse] [InternationalLogistics] [InternationalLo] processing, …".
const WAREHOUSE_LABELS = /^\s*\[([^[\]]{1,60})\]\s*(?:\[[^[\]]{1,60}\]\s*)*(?=[^\s[])/;
const WAREHOUSE_CITY = /^(\p{Lu}[\p{L} '-]*?) warehouse$/u;

/** A warehouse row's wording without its labels, and the city its first label names; null for any other row. */
function warehouseRow(wording: string): { description: string; location: string | null } | null {
  const labels = WAREHOUSE_LABELS.exec(wording);
  if (!labels) return null;
  const rest = wording.slice(labels[0].length);
  return { description: rest.charAt(0).toUpperCase() + rest.slice(1), location: WAREHOUSE_CITY.exec(labels[1]!.trim())?.[1] ?? null };
}

/** Spaces before punctuation, empty brackets and separators at either end removed. */
function tidy(text: string): string {
  return clean(text.replace(/【\s*】/g, '').replace(/\s+([,，;；.。])/g, '$1')).replace(/^[\s,，;；]+|[\s,，;；]+$/g, '');
}

/**
 * A scan's wording without the scanning clerk. Pickup, delivery and signature
 * scans name the courier, the scanning clerk and the recipient, and in some
 * countries the courier's phone, in 【】 after fixed English and Chinese
 * labels. The courier, the phone and the recipient who signed stay.
 */
export function speedafWording(raw: string): string {
  return tidy(raw.replace(LEADING_CLERK, '').replace(CLERK, '').replace(CLERK_LABEL, ''));
}

/** A wording without the courier, the recipient who signed or a phone number, for its stage. */
export function speedafStageWording(wording: string): string {
  return tidy(wording.replace(COURIER, '').replace(RECIPIENT, '').replace(RECIPIENT_LABEL, '').replace(PHONE, '')) || wording;
}

/** The recipient a delivery's wording says signed, or an empty string. */
export function speedafSigner(wording: string): string {
  const match = SIGNER.exec(wording.replace(COURIER, ''));
  const name = clean(match?.[1] ?? match?.[2] ?? '', 100).replace(/[\s.:-]+$/, '');
  return /\p{L}/u.test(name) ? name : '';
}

// The courier of a delivery round, in 【】 after their label, then their phone in a second pair where the country shows it.
const ROUND_COURIER = /(?:(?:delivery|the) courier is|派件员是)\s*【([^】]*)】(?:\s*【([^】]*)】)?/i;

/** The courier the newest delivery round names, masked or not, with their phone when it is whole. */
function roundCourier(newestFirst: readonly CarrierEvent[]): Pick<CarrierResult, 'courier_name' | 'courier_phone'> {
  for (const { stage, description } of newestFirst) {
    const match = stage === 'out_for_delivery' ? ROUND_COURIER.exec(description ?? '') : null;
    const name = clean(match?.[1], 100);
    if (!/\p{L}/u.test(name)) continue;
    const phone = clean(match![2], 40);
    return { courier_name: name, ...(/^\+?[\d\s().-]{6,}$/.test(phone) ? { courier_phone: phone } : {}) };
  }
  return {};
}

// The site's notice to collect the parcel: "Your parcel arrived at 【site】. Please come to collect with the Pick-Up Code."
const COLLECT_AT = /^Your parcel arrived at\s*【([^】]+)】/i;

/** The site a parcel waits at, or was collected from: the one its notice names, unless it has moved since. */
function collectionSite(stage: Stage | undefined, newestFirst: readonly CarrierEvent[]): string {
  if ((stage !== 'ready_for_pickup' && stage !== 'delivered') || lastMovement(newestFirst) !== 'ready_for_pickup') return '';
  const notice = newestFirst.find((event) => event.stage === 'ready_for_pickup');
  return clean(COLLECT_AT.exec(notice?.description ?? '')?.[1], 120);
}

/** The offset `timezone` gives in hours, in minutes; null when it gives none a clock can have. */
function offsetMinutes(value: unknown): number | null {
  const hours = typeof value === 'number' ? value
    : typeof value === 'string' && /^[+-]?\d{1,2}(?:\.\d{1,2})?$/.test(value.trim()) ? Number(value) : Number.NaN;
  const minutes = hours * 60;
  return Number.isInteger(minutes) && minutes % 15 === 0 && minutes >= -12 * 60 && minutes <= 14 * 60 ? minutes : null;
}

/**
 * A scan's time. `time` is the scanning site's wall clock and `timezone` its
 * offset in hours: 8 for the Chinese warehouses, 2 in South Africa. Without a
 * usable offset the wall clock is kept as it is.
 */
function scanTime(row: Record<string, unknown>): { time: string } | { local_time: string } {
  const stamp = text(row, 'time', 64);
  const local = stamp.replace(' ', 'T');
  const minutes = offsetMinutes(row.timezone);
  const parsed = firstOccurrence(DateTime.fromISO(local, { zone: minutes === null ? 'UTC' : FixedOffsetZone.instance(minutes) }));
  // Luxon rolls 24:00:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!WALL_CLOCK.test(stamp) || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'Speedaf returned an invalid scan time');
  }
  const iso = minutes === null ? null : parsed.toISO({ suppressMilliseconds: true });
  return iso ? { time: iso } : { local_time: local };
}

function sortKey(event: CarrierEvent): number {
  return typeof event.time === 'string'
    ? DateTime.fromISO(event.time, { setZone: true }).toMillis()
    : DateTime.fromISO(event.local_time as string, { zone: 'UTC' }).toMillis();
}

/**
 * A scan's code: its `action`, then its `subAction` after a colon when the two
 * differ. An issue scan (-1) gives its reason only in the sub-action.
 */
export function speedafCode(row: Record<string, unknown>): string {
  const action = cleanScalar(row.action, 16);
  const detail = cleanScalar(row.subAction, 16);
  return action && detail && detail !== action ? `${action}:${detail}` : action;
}

// The day an issue scan says the delivery was moved to.
const RESCHEDULED = /Reschedule Time\s*【(\d{4})-(\d{2})-(\d{2})\b[^】]*】/i;
// Movements inside the network leave an agreed day standing; any other scan answers it.
const MOVEMENT: ReadonlySet<string | undefined> = new Set(['in_transit', undefined]);

/** The new day of a rescheduled delivery, until the round, or a scan dated after that day. */
function rescheduledDay(newestFirst: readonly CarrierEvent[]): string | null {
  const agreed = RESCHEDULED.exec(newestFirst.find((event) => !MOVEMENT.has(event.stage))?.description ?? '');
  const day = agreed ? calendarDay(Number(agreed[1]), Number(agreed[2]), Number(agreed[3])) : null;
  const latest = String(newestFirst[0]!.time ?? newestFirst[0]!.local_time).slice(0, 10);
  return day && latest <= day ? day : null;
}

function projectRow(row: Record<string, unknown>, taxDue: boolean): { key: string; event: CarrierEvent } {
  const code = speedafCode(row);
  // English, else Chinese: the two wordings whose person clauses are known. `msgLoc`,
  // the destination country's language, can be one whose labels are not.
  const wording = speedafWording(text(row, 'msgEng') || text(row, 'message') || text(row, 'actionName', 200));
  const warehouse = warehouseRow(wording);
  const description = warehouse?.description ?? wording;
  if (!description) throw new SchemaError(PROVIDER, 'Speedaf returned a scan without wording');
  const when = scanTime(row);
  const staged = speedafStage(code, speedafStageWording(description));
  const event: CarrierEvent = {
    ...when,
    description,
    ...(warehouse?.location ? { location: warehouse.location } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    ...(isSpeedafReturning(code) ? { return_state: 'under_way' as const } : {}),
    // A pending-tax scan carries the link the recipient pays the tax at.
    ...(taxDue && text(row, 'payUrl') ? { recipient_action: 'duties' as const } : {}),
  };
  return { key: JSON.stringify([when, code, description]), event };
}

/**
 * A multi-piece waybill's entry: no number or scan of its own, its main waybill (`mainCode`) and its
 * pieces, in transit and signed for, under their own numbers. Null for any other entry.
 */
function piecesOf(entry: Record<string, unknown>): { main: string; pieces: string[] } | null {
  if (entry.mailNo !== null || typeof entry.mainCode !== 'string') return null;
  const lists = [entry.transitList, entry.signList];
  if (lists.some((list) => list !== null && list !== undefined && !Array.isArray(list))) return null;
  const pieces = lists.flatMap((list): unknown[] => (Array.isArray(list) ? list : []))
    .flatMap((piece) => (isRecord(piece) && typeof piece.subMailNo === 'string' ? [piece.subMailNo.toUpperCase()] : []));
  return { main: entry.mainCode.toUpperCase(), pieces };
}

/** The reply's shipments, after its envelope; each names its number or is a multi-piece waybill's. */
function shipments(payload: unknown): Record<string, unknown>[] {
  if (!isRecord(payload) || typeof payload.success !== 'boolean') throw new SchemaError(PROVIDER, 'Speedaf returned an invalid envelope');
  if (!payload.success) {
    const message = isRecord(payload.error) ? clean(payload.error.message, 200) : '';
    if (THROTTLED.test(message)) throw new RateLimitedError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'Speedaf did not complete the lookup');
  }
  if (!Array.isArray(payload.data)) throw new SchemaError(PROVIDER, 'Speedaf returned a reply without shipments');
  const entries: unknown[] = payload.data;
  const unnamed = entries.find((entry) => !isRecord(entry) || (typeof entry.mailNo !== 'string' && !piecesOf(entry)));
  if (unnamed !== undefined) throw new SchemaError(PROVIDER, `Speedaf returned a shipment without its number (${entryLayout(unnamed)})`);
  return payload.data as Record<string, unknown>[];
}

/** The kinds of an unnamed entry's identifying fields, never their values, so a log shows which layout came back. */
function entryLayout(entry: unknown): string {
  if (!isRecord(entry)) return entry === null ? 'null' : typeof entry;
  const kind = (value: unknown) => (value === undefined ? 'absent' : value === null ? 'null' : Array.isArray(value) ? 'list' : typeof value);
  return ['mailNo', 'mainCode', 'transitList', 'signList', 'tracks'].map((field) => `${field} ${kind(entry[field])}`).join(', ');
}

/**
 * Whether the reply of `listExpressTrack` lists the number as a piece of a multi-piece waybill. The
 * tracking page then asks for that piece's scans (`expressTrack/details`).
 */
export function speedafListsPiece(payload: unknown, raw: string): boolean {
  const number = normalizeSpeedafNumber(raw);
  const entries = shipments(payload);
  return !entries.some((entry) => entry.mailNo === number)
    && entries.some((entry) => piecesOf(entry)?.pieces.includes(number) === true);
}

/** The main waybill of a piece the reply of `listExpressTrack` lists, and its pieces when the list holds as many as the waybill has. */
export function speedafShipment(payload: unknown, raw: string): Pick<CarrierResult, 'shipment_number' | 'piece_numbers'> {
  const number = normalizeSpeedafNumber(raw);
  for (const entry of shipments(payload)) {
    const listed = piecesOf(entry);
    if (listed?.pieces.includes(number)) {
      return { shipment_number: listed.main, ...(new Set(listed.pieces).size === entry.subTotalQty ? { piece_numbers: listed.pieces } : {}) };
    }
  }
  return {};
}

/**
 * The reply of `listExpressTrack` for one number, or of `expressTrack/details` for one piece
 * (`piece`). It always answers HTTP 200 with `success`, `error` and `data`, one entry per number
 * asked. The entry must name the number asked. An entry without a destination country or a scan
 * is a number Speedaf does not know; a record with its country but no scan, a multi-piece
 * waybill's main number, or a piece without a scan, is listed with no history to show.
 */
export function parseSpeedaf(payload: unknown, raw: string, options: { piece?: boolean } = {}): CarrierResult {
  const number = normalizeSpeedafNumber(raw);
  const entries = shipments(payload);
  const entry = entries.find((candidate) => candidate.mailNo === number);
  if (!entry) {
    if (entries.some((candidate) => piecesOf(candidate)?.main === number)) {
      throw new NoHistoryError(PROVIDER, 'Speedaf lists the waybill\'s pieces under their own numbers', { reason: 'listed' });
    }
    throw new IndeterminateError(PROVIDER, 'Speedaf did not answer for the shipment');
  }
  const rows = entry.tracks ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'Speedaf returned a shipment with invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Speedaf returned an oversized history');
  const country = text(entry, 'countryCode', 8).toUpperCase();
  if (!rows.length && !country && !options.piece) throw new NotFoundError(PROVIDER);

  const flagged = entry.blExceptionSign === true;
  // 1 is a tax to pay, which the page links to, 2 one that is paid.
  const taxDue = entry.taxPayStatus === 1;
  const seen = new Set<string>();
  const events: { event: CarrierEvent; index: number }[] = [];
  let foreign = 0;
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Speedaf returned an invalid scan');
    const owner = text(row, 'mailNo', 64);
    // Only the waybill's own scans; a multi-piece waybill's pieces are not followed.
    if (owner && owner.toUpperCase() !== number) {
      foreign += 1;
      continue;
    }
    if (!flagged && cleanScalar(row.action, 16) === HIDDEN_ACTION) continue;
    const scan = projectRow(row, taxDue);
    if (seen.has(scan.key)) continue;
    seen.add(scan.key);
    events.push({ event: scan.event, index: events.length });
  }
  if (!events.length) {
    if (foreign) throw new IndeterminateError(PROVIDER, 'Speedaf answered with scans of another shipment');
    // Speedaf lists the waybill, with its destination or with scans the page hides.
    throw new NoHistoryError(PROVIDER, 'Speedaf lists the waybill without a scan to show', { reason: 'listed' });
  }
  // Newest first, as the reply orders them; scans on one clock keep their order.
  const newestFirst = events
    .map(({ event, index }) => ({ event, index, key: sortKey(event) }))
    .sort((a, b) => (a.key === b.key ? a.index - b.index : b.key - a.key))
    .map(({ event }) => event);

  const newest = newestFirst[0]!;
  const current = newestFirst.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  const delivered = stage === 'delivered' && typeof current!.time === 'string' ? current!.time : null;
  // A piece's entry has no country of its own; its scans name the recipient's.
  const destination = country || rows.map((row: Record<string, unknown>) => text(row, 'receiverCountryCode', 8).toUpperCase()).find(Boolean) || '';
  const site = collectionSite(stage, newestFirst);
  const signer = stage === 'delivered' ? speedafSigner(current!.description ?? '') : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: typeof newest.time === 'string' ? newest.time : null,
    ...(typeof newest.local_time === 'string' ? { last_update_local: newest.local_time } : {}),
    expected_delivery: rescheduledDay(newestFirst),
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...roundCourier(newestFirst),
    ...(site ? { pickup_point: site } : {}),
    ...(COUNTRY.test(destination) ? { destination_country: destination } : {}),
    events: newestFirst.slice(0, MAX_EVENTS),
    ...(newestFirst.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
