import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { egxpressStage } from './status.js';

export const PROVIDER = 'EGXPRESS';
export const EGXPRESS_MAX_BYTES = 1_000_000;
const MAX_ROWS = 1_000;
const MAX_EVENTS = 200;
// The domestic format in the carrier's bulk-tracking example file, also offered by detection.
const NUMBER = /^FED20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{8}$/;
const DAY = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const CLOCK = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const CODE = /^[A-Z0-9]{1,12}$/;
// Delivery rows append who took the parcel and the number of their identity document: "Delivered To :NAME ID:<number>".
const DOCUMENT = /\s*\bID\s*:.*$/i;
const RECIPIENT = /\b(?:delivered\s+to|signed\s+(?:for\s+)?by|received\s+by)\b.*$/i;
// "Delivered To :NAME", the person who took the parcel.
const DELIVERED_TO = /^delivered\s+to\s*:\s*(.+)$/i;
// The phones at the end of the consignee details, run together or apart.
const PHONES = /(?:[\s,;/()+-]*\d{7,})+[\s,;/()-]*$/;

export function normalizeEgxpressNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'EGXPRESS domestic waybills use FED, a date and eight digits');
  return number;
}

function invalid(message: string): never {
  throw new SchemaError(PROVIDER, message);
}

/** A display field is text, never an object whose stringification could hide schema drift. */
function text(value: unknown, field: string, maxLength = 500): string {
  if (value !== null && value !== undefined && typeof value !== 'string') invalid(`EGXPRESS returned an invalid ${field}`);
  return clean(value, maxLength);
}

/** A row's words without the number of a person's identity document. */
function wording(value: unknown, field: string): string {
  return clean(text(value, field).replace(DOCUMENT, ''), 500);
}

/** The page only changes the clock's presentation to AM/PM; the feed states no zone. */
function localClock(day: unknown, time: unknown): string {
  const date = DAY.exec(paddedDate(text(day, 'scan date', 40)));
  const calendar = date ? calendarDay(Number(date[3]), Number(date[2]), Number(date[1])) : null;
  if (!calendar || date?.[3] === '0000' || date?.[3] === '0001') invalid('EGXPRESS returned an invalid scan date');
  const raw = text(time, 'scan time', 40);
  if (!raw) return calendar;
  const clock = CLOCK.exec(raw);
  if (!clock || Number(clock[1]) > 23 || Number(clock[2]) > 59 || Number(clock[3] ?? 0) > 59) invalid('EGXPRESS returned an invalid scan time');
  return `${calendar}T${clock[1]!.padStart(2, '0')}:${clock[2]}:${clock[3] ?? '00'}`;
}

/** The wording the stage is read from, without the name and identity document a delivery row adds. */
function stageWording(code: string, remarks: string): string {
  if (code === 'POD') return 'Delivered';
  return clean(remarks.replace(RECIPIENT, (label) => /^delivered/i.test(label) ? 'Delivered' : 'Received'), 500);
}

function scan(value: unknown): CarrierEvent {
  if (!isRecord(value)) invalid('EGXPRESS returned an invalid scan');
  const rawCode = typeof value.status === 'number' && Number.isSafeInteger(value.status) && value.status >= 0
    ? String(value.status) : text(value.status, 'scan code', 40).toUpperCase();
  if (!CODE.test(rawCode)) invalid('EGXPRESS returned a scan without its status code');
  const remarks = wording(value.remarks, 'scan description');
  const description = remarks || (rawCode === 'POD' ? 'Delivered' : '');
  if (!description) invalid('EGXPRESS returned a scan without its description');
  const location = text(value.location, 'scan location', 160);
  const staged = egxpressStage(rawCode, stageWording(rawCode, remarks));
  return {
    local_time: localClock(value.transdate, value.transTime),
    description,
    ...(location ? { location } : {}),
    provider_code: rawCode,
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
}

/** Who took the parcel, from the newest delivery row that names them. */
function signatory(rows: readonly unknown[]): string {
  for (const row of rows) {
    if (!isRecord(row) || row.status !== 'POD') continue;
    const name = DELIVERED_TO.exec(wording(row.deliveredTo, 'delivery recipient') || wording(row.remarks, 'scan description'))?.[1];
    if (name) return clean(name, 160);
  }
  return '';
}

/**
 * The consignee's address. The reply writes their name, the street twice, the town and their phones run together:
 * "<name>,<street>,<street>,<town>,<phones>".
 */
function addressOf(details: string, receiver: string): string {
  if (!receiver || !details.toUpperCase().startsWith(receiver.toUpperCase())) return '';
  const parts = details.slice(receiver.length).replace(PHONES, '').split(',').map((part) => part.trim()).filter(Boolean);
  if (/^[\d\s+()/-]+$/.test(parts.at(-1) ?? '')) parts.pop();
  return clean([...new Set(parts)].join(', '), 300);
}

/**
 * One guest domestic result, bound to the whole AWB the service returns. The
 * shipment's summary fields are often empty; dated history supplies the state.
 * The sender, the recipient's name and address, who took the parcel and the
 * weight are kept; account, cash and package-content fields are never projected.
 */
export function parseEgxpress(payload: unknown, raw: string): CarrierResult {
  const number = normalizeEgxpressNumber(raw);
  if (!isRecord(payload) || !Array.isArray(payload.trackInfo)) invalid('EGXPRESS returned an invalid tracking reply');
  // An observed carrier notice, not HTTP 200 or the error code on its own.
  if (payload.code === -1 && payload.description === 'Status Not Found for This AWBNo.' && payload.trackInfo.length === 0) {
    throw new NotFoundError(PROVIDER);
  }
  if (payload.code !== 101 || payload.description !== 'SUCCESS') invalid('EGXPRESS returned an unrecognized tracking reply');
  if (payload.trackInfo.length === 0) throw new NoHistoryError(PROVIDER, undefined, { reason: 'portal_not_found' });
  if (payload.trackInfo.length !== 1) invalid('EGXPRESS returned an ambiguous tracking reply');
  const track: unknown = payload.trackInfo[0];
  if (!isRecord(track) || !isRecord(track.shipmentInformation)) invalid('EGXPRESS returned a reply without shipment information');
  const shipment = track.shipmentInformation;
  if (typeof shipment.awbNo !== 'string' || !shipment.awbNo) invalid('EGXPRESS returned a shipment without its waybill');
  // Compare before any display-length cap, so a suffix cannot disappear.
  if (normalizeTrackingNumber(shipment.awbNo) !== number) throw new IndeterminateError(PROVIDER, 'EGXPRESS answered for another waybill');
  if (!Array.isArray(track.trackList) || track.trackList.length > MAX_ROWS) invalid('EGXPRESS returned an invalid scan history');
  if (!track.trackList.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'portal_not_found' });
  // The API and the page's descending view are newest first. Keep that order
  // for tied clocks and for any row whose clock contains only its day.
  const events = track.trackList.map(scan);
  const newest = events[0]!;
  const staged = newest.stage ? { stage: newest.stage as Stage, source: newest.stage_source! } : null;
  const receiver = text(shipment.receiver, 'recipient', 160);
  const address = addressOf(text(shipment.consigneeDetails, 'recipient address'), receiver);
  const signedBy = signatory(track.trackList);
  const sender = clean(shipment.sender, 160);
  // The page writes "kg" after it.
  const weight = Number(cleanScalar(shipment.weight, 20) || Number.NaN);
  return {
    status: staged ? languageStageStatus(staged.stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.source } : {}),
    last_status_text: newest.description,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    ...(weight > 0 && Number.isFinite(weight) ? { weight_kg: weight } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(signedBy ? { signed_by: signedBy } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
