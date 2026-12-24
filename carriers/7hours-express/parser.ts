import { DateTime } from 'luxon';
import { SEVEN_HOURS_HOST, validateSevenHoursTrackingUrl } from '../../core/catalog/urls.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { sevenHoursStage, statusMap } from './status.js';

export const PROVIDER = '7 Hours Express';
export const CARRIER = '7hours-express';
/** The Parse cloud function the tracking page's script asks for an order. */
export const SEVEN_HOURS_LOOKUP = `https://${SEVEN_HOURS_HOST}/parse/functions/queryOrderV2`;
/** The application id the tracking page's script sends with every visitor's request. */
export const SEVEN_HOURS_APPLICATION_ID = 'G94fEYbRDWWqZZoALmSie3iIEmKhGnJfVFHDBFit'; // gitleaks:allow
// An order without rows is under 100 bytes; each row adds its wording, a note and photo links.
export const SEVEN_HOURS_MAX_BYTES = 512 * 1024;
/** Parse's code for an error its cloud function throws, which the lookup's own refusals carry. */
const SCRIPT_FAILED = 141;
/** Parse's code for a request over the server's rate limit. */
const REQUEST_LIMIT_EXCEEDED = 155;
/** The lookup's refusal, asked in English, of an order id it holds no order under, whatever its letter case. */
export const SEVEN_HOURS_NOT_FOUND = 'Invalid Tracking Number';

// The order id in capitals, as the tracking number keeps it: six to 32 letters and digits.
const NUMBER = /^[A-Z0-9]{6,32}$/;
// A firewall's, CDN's or bot check's page in place of the service's JSON.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|403 Forbidden)|_cf_chl_opt|cf-turnstile|challenge-platform|captcha/i;
const MAX_ROWS = 200;
// No public reply with rows is known, so a row's date and time are read only in these forms, and
// any other is a changed reply rather than a guess: 2026-11-20 or 2026/11/20, 11/20/2026 as the US
// writes it, then 14:05 or 14:05:09, or 2:05 PM.
const YEAR_FIRST = /^(\d{4})([-/])(\d{2})\2(\d{2})$/;
const MONTH_FIRST = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const CLOCK = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
const CLOCK_12 = /^(\d{2}):(\d{2})(?::(\d{2}))? ?([AP])\.?M\.?$/i;
// A row's note as the page shows it under the wording: where the row happened, a town or a facility,
// and on a delivery the place the parcel was left after " - ", as "Town - Door". A place is a few words
// of letters; a note with a digit or more words says something else, and follows the wording.
const PLACE_PART = /^\p{L}[\p{L}\p{M}.'’&-]*(?: \p{L}[\p{L}\p{M}.'’&-]*){0,3}$/u;
const MAX_PLACE = 60;

/** An order's tracking number: its order id in capitals, as detection keeps it. */
export function normalizeSevenHoursNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, '7 Hours Express order ids have 6 to 32 letters and digits');
  return number;
}

/**
 * The order id as the tracking link writes it. The service matches the id case-sensitively, and the
 * tracking number keeps it only in capitals, so the id is read from the link.
 */
export function sevenHoursOrderId(trackingUrl: string, raw: string): string {
  const number = normalizeSevenHoursNumber(raw);
  try {
    return new URL(validateSevenHoursTrackingUrl(trackingUrl, number)).searchParams.get('objectId')!;
  } catch (cause) {
    throw new InvalidInputError(PROVIDER, cause instanceof Error ? cause.message : 'Invalid 7 Hours Express tracking link');
  }
}

/** Whether a reply is a block page instead of the service's JSON. */
export function isSevenHoursBlocked(body: string): boolean {
  return BLOCKED.test(body.slice(0, 64_000));
}

/** The service's reply as JSON, or the reason it is not one. */
export function sevenHoursJson(body: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (isSevenHoursBlocked(body)) throw new ChallengeError(PROVIDER, '7 Hours Express answered with a browser check', { cause });
    throw new SchemaError(PROVIDER, '7 Hours Express returned a reply that is not JSON', { cause });
  }
}

/** A Parse error reply, `{"code": …, "error": …}`, or undefined for any other reply. */
function parseError(payload: unknown): { code: number; error: string } | undefined {
  return isRecord(payload) && typeof payload.code === 'number' && typeof payload.error === 'string' && Object.keys(payload).length === 2
    ? { code: payload.code, error: payload.error } : undefined;
}

/** The lookup's own refusal of an order id it holds no order under. */
export function sevenHoursNotFound(payload: unknown): boolean {
  const refusal = parseError(payload);
  return refusal?.code === SCRIPT_FAILED && refusal.error === SEVEN_HOURS_NOT_FOUND;
}

/** Whether a Parse error reply says the server's rate limit refused the request. */
export function sevenHoursRateLimited(payload: unknown): boolean {
  return parseError(payload)?.code === REQUEST_LIMIT_EXCEEDED;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** A row's date and time as one wall clock, `yyyy-MM-ddTHH:mm` with the seconds the row gives. */
function wallClock(date: unknown, time: unknown): string {
  if (typeof date !== 'string' || typeof time !== 'string') return invalid('7 Hours Express returned a row without its date and time');
  const day = paddedDate(clean(date, 20));
  const clock = paddedDate(clean(time, 20));
  const ymd = YEAR_FIRST.exec(day);
  const mdy = MONTH_FIRST.exec(day);
  const ymdText = ymd ? `${ymd[1]}-${ymd[3]}-${ymd[4]}` : mdy ? `${mdy[3]}-${mdy[1]}-${mdy[2]}` : '';
  const h24 = CLOCK.exec(clock);
  const h12 = CLOCK_12.exec(clock);
  let hms = '';
  if (h24) hms = `${h24[1]}:${h24[2]}${h24[3] ? `:${h24[3]}` : ''}`;
  else if (h12 && Number(h12[1]) >= 1 && Number(h12[1]) <= 12) {
    const hour = (Number(h12[1]) % 12) + (h12[4]!.toUpperCase() === 'P' ? 12 : 0);
    hms = `${String(hour).padStart(2, '0')}:${h12[2]}${h12[3] ? `:${h12[3]}` : ''}`;
  }
  const local = ymdText && hms ? `${ymdText}T${hms}` : '';
  // Parsing in UTC checks the calendar and clock digits only; the wall clock keeps no zone. Luxon rolls
  // 24:00 over to the next day, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!local || !parsed.isValid || parsed.toFormat(local.length > 16 ? "yyyy-MM-dd'T'HH:mm:ss" : "yyyy-MM-dd'T'HH:mm") !== local) {
    return invalid('7 Hours Express returned a row with a date or time in a form it is not read in');
  }
  return local;
}

/** A row's note as its place, as the carrier writes it, when it names a place and nothing more. */
function placeOf(note: unknown): string | undefined {
  const text = clean(note, MAX_PLACE + 1);
  if (!text || text.length > MAX_PLACE) return undefined;
  const parts = text.split(' - ');
  return parts.length <= 2 && parts.every((part) => PLACE_PART.test(part)) ? text : undefined;
}

/**
 * One row: its wall clock, its wording and its place, read from the note beside it. A note that is
 * not a place, such as where the courier left the parcel, follows the wording in brackets. The
 * delivery photos and the driver's and delivery address's coordinates are never read.
 */
function eventOf(row: unknown): CarrierEvent {
  if (!isRecord(row)) return invalid('7 Hours Express returned an invalid row');
  const local = wallClock(row.date, row.time);
  const description = typeof row.text === 'string' ? clean(row.text, 300) : '';
  if (!description) return invalid('7 Hours Express returned a row without its wording');
  const stage = sevenHoursStage(description);
  const location = placeOf(row.note);
  const note = location ? '' : clean(row.note, 300);
  return { local_time: local, ...(location ? { location } : {}), description: note ? `${description} (${note})` : description, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
}

/**
 * The reply of `queryOrderV2`, the cloud function 7 Hours Express's tracking page asks:
 * `{"result": {"objectId": <order>, "status": [<row>, …]}}`. The page shows each row's date and time
 * as the reply writes them, with no zone, so each stays a wall clock: a Node lookup dates it on the
 * carrier's clock, Pacific time, where it delivers. The page draws its map from the last row with
 * coordinates and keeps the last photo, so the rows most likely run oldest first: they are read
 * newest first by their clocks, and rows of one clock in the reverse of the reply's order.
 */
export function parseSevenHours(payload: unknown, order: string): CarrierResult {
  if (!isRecord(payload) || !isRecord(payload.result)) return invalid('7 Hours Express returned a reply without its order');
  const { objectId, status } = payload.result;
  if (objectId !== undefined && objectId !== null && typeof objectId !== 'string') return invalid('7 Hours Express returned an invalid order id');
  if (typeof objectId === 'string' && objectId !== order) throw new IndeterminateError(PROVIDER, '7 Hours Express answered for another order');
  if (!Array.isArray(status)) return invalid('7 Hours Express returned an order without its status list');
  if (status.length > MAX_ROWS) return invalid('7 Hours Express returned too many rows');
  if (!status.length) throw new NoHistoryError(PROVIDER, '7 Hours Express lists the order without a status yet', { reason: 'listed' });
  const events = status.map((row, index) => ({ event: eventOf(row), index }))
    .sort((left, right) => right.event.local_time!.localeCompare(left.event.local_time!) || right.index - left.index)
    .map(({ event }) => event);
  const newest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  // "Town - Door": what follows the town on a delivery is where the parcel was left.
  const left = stage === 'delivered' ? events.find((event) => event.stage === 'delivered')?.location?.split(' - ')[1] : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time!,
    expected_delivery: null,
    ...(left ? { delivery_note: left } : {}),
    events,
  };
}
