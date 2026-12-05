/**
 * Miles Express's tracker, a Bizhandle booking system at booking.milesxp.com. The tracking page
 * (`/tracking?tracking_no=<number>`) opens a Laravel session and posts its form, the numbers as
 * `tracking_ids` with the page's `_token`, to `/ajax/tracking/searchTrackings`. The reply is JSON:
 * `status` 200, the numbers asked as `tracking_no`, and `trackings`, one row per booking. A booking
 * found has `exists` true, its references (`miles_ref`, `hawb`, `mawb` and the former ones), its
 * latest status as `last_booking_status` (the status's `name` and the `created_at` it was set), the
 * consignee's country and, when the booking has them, `milestones`, each with a `timestamp`, a
 * `status` and a `country`. A number it does not hold gets a row with `exists` false and the number
 * in `tracking_no`; a form refused gets `status` 400 and an `error` by field.
 *
 * A row carries many more fields than the page shows. Each row is cut down to the fields above as
 * soon as the reply is parsed (`keepParcelFields`), before anything else reads it, so no other
 * field can reach a result, an error or a log.
 *
 * The page shows the times as the reply gives them: a time without an offset is a wall clock.
 */
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap } from './status.js';

export const PROVIDER = 'Miles Express';
export const MILES_PAGE_MAX_BYTES = 1024 * 1024;
// A found booking's row can run to several megabytes; only its references, status, milestones
// and the consignee's country are kept.
export const MILES_MAX_BYTES = 16 * 1024 * 1024;
const MAX_EVENTS = 300;
// Miles references are twelve digits; the tracker also finds a booking by its air waybills. The
// form splits its field on spaces, commas and semicolons, so one number is letters, digits and
// hyphens, 6 to 30 of them, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,30}$/;
// "2026-03-14 10:32:05", an ISO time with or without an offset, or a day-first date and time.
const ISO = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})?$/;
const DAY_FIRST = /^(\d{2})[/.-](\d{2})[/.-](\d{4})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
// The references a booking is found by, and must carry when found.
const REFERENCES = ['miles_ref', 'hawb', 'mawb', 'booking_reference', 'old_miles_ref', 'old_hawb'] as const;

/** A reference, status or time as the reply gives it: a string or a number, nothing nested. */
const scalar = (value: unknown) => (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined);

/**
 * The fields of a row the tracker's page reads for the parcel: whether it exists, the number asked,
 * the booking's references, its latest status's name and time, the consignee's country code and the
 * milestones' time, status and place. Every other field is dropped. A list or entry of the wrong type
 * is kept as an invalid marker, so the reading still refuses it.
 */
export function keepParcelFields(row: Record<string, unknown>): Record<string, unknown> {
  const kept: Record<string, unknown> = { exists: row.exists === true };
  const asked = Array.isArray(row.tracking_no) ? row.tracking_no.map(scalar).filter((entry) => entry !== undefined) : scalar(row.tracking_no);
  if (asked !== undefined) kept.tracking_no = asked;
  for (const key of REFERENCES) {
    const value = scalar(row[key]);
    if (value !== undefined) kept[key] = value;
  }
  const latest = row.last_booking_status;
  if (isRecord(latest)) {
    kept.last_booking_status = {
      created_at: scalar(latest.created_at) ?? null,
      status: isRecord(latest.status) ? { name: scalar(latest.status.name) ?? null } : null,
    };
  } else if (latest !== undefined) {
    kept.last_booking_status = null;
  }
  const consignee = row.consignee_address;
  if (isRecord(consignee) && isRecord(consignee.country)) {
    kept.consignee_address = { country: { code: scalar(consignee.country.code) ?? null } };
  }
  const milestones = row.milestones;
  if (Array.isArray(milestones)) {
    kept.milestones = milestones.map((milestone) => (isRecord(milestone) ? {
      timestamp: scalar(milestone.timestamp) ?? null,
      status: scalar(milestone.status) ?? null,
      country: isRecord(milestone.country) ? { name: scalar(milestone.country.name) ?? null } : scalar(milestone.country) ?? null,
    } : null));
  } else if (milestones !== undefined && milestones !== null) {
    kept.milestones = 'invalid';
  }
  return kept;
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A Miles Express number, upper case and without spaces, the form taking one number per space. */
export function normalizeMilesNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 letters, digits and hyphens`);
  return number;
}

/** The tracking page's form token, which the lookup posts back with the session's cookies. */
export function readMilesToken(html: string): string | null {
  for (const input of html.matchAll(/<input\b[^>]*>/gi)) {
    if (!/\bname=["']_token["']/i.test(input[0])) continue;
    const value = /\bvalue=["']([A-Za-z0-9]{20,100})["']/i.exec(input[0])?.[1];
    if (value) return value;
  }
  return null;
}

/** A time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  const raw = text(value, 40);
  const iso = ISO.exec(raw);
  const dayFirst = iso ? null : DAY_FIRST.exec(raw);
  const parts = iso ? [iso[1], iso[2], iso[3], iso[4], iso[5], iso[6]] : dayFirst ? [dayFirst[3], dayFirst[2], dayFirst[1], dayFirst[4], dayFirst[5], dayFirst[6]] : null;
  if (!parts) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  const [year, month, day, hour, minute] = parts.slice(0, 5).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  }
  const wall = `${parts[0]}-${parts[1]}-${parts[2]}T${parts[3]}:${parts[4]}:${parts[5] ?? '00'}`;
  const offset = iso?.[7];
  if (!offset) return { local_time: wall };
  return { time: new Date(`${wall}${offset === 'Z' ? 'Z' : offset.replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2')}`).toISOString() };
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

const echoes = (value: unknown, number: string) => (Array.isArray(value) ? value : [value])
  .some((entry) => (typeof entry === 'string' || typeof entry === 'number') && squeeze(String(entry)) === number);

/** Whether a booking carries the number as one of its references. */
const carries = (row: Record<string, unknown>, number: string) => REFERENCES.some((key) => {
  const value = row[key];
  return (typeof value === 'string' || typeof value === 'number') && squeeze(String(value)) === number;
});

/** A milestone's or the country's place: its name. */
function place(value: unknown): string {
  if (isRecord(value)) return text(value.name, 80);
  return text(value, 80);
}

const wording = (description: string) => {
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
};

/** The lookup's reply for one number: the booking that carries it, or a row that says it does not exist. */
export function parseMilesReply(body: string, raw: string): CarrierResult {
  const number = normalizeMilesNumber(raw);
  const reply = parseJson(body);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.status !== 200) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`, { status: typeof reply.status === 'number' ? reply.status : undefined });
  }
  const listed = reply.trackings;
  if (!Array.isArray(listed) || listed.length === 0 || listed.length > 20 || !listed.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of bookings`);
  }
  // Nothing past this line sees a field the parcel's page does not read.
  const rows = listed.map(keepParcelFields);
  const found = rows.filter((row) => row.exists === true);
  if (!found.length) {
    // Each number asked gets its own row; the one asked must be named.
    if (rows.some((row) => echoes(row.tracking_no, number)) && echoes(reply.tracking_no, number)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  const bound = found.filter((row) => carries(row, number));
  if (bound.length === 0) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another booking`);
  if (bound.length > 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered with several bookings for the number`);
  const booking = bound[0]!;

  const latestStatus = isRecord(booking.last_booking_status) ? booking.last_booking_status : null;
  const current = latestStatus && isRecord(latestStatus.status) ? text(latestStatus.status.name, 200) : '';
  const milestones = booking.milestones ?? [];
  if (!Array.isArray(milestones) || milestones.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of milestones`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const milestone of milestones) {
    if (!isRecord(milestone)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone`);
    const description = text(milestone.status, 300);
    if (!description) continue;
    const when = readClock(milestone.timestamp);
    const location = place(milestone.country);
    const key = JSON.stringify([when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = wording(description);
    events.push({ ...when, description, ...(location ? { location } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!current && !events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned a booking without its status`);

  const country = isRecord(booking.consignee_address) && isRecord(booking.consignee_address.country)
    ? text(booking.consignee_address.country.code, 4).toUpperCase() : '';
  const destination = /^[A-Z]{2}$/.test(country) ? { destination_country: country } : {};
  // A booking found by an air waybill gives its Miles reference as the canonical number.
  const reference = typeof booking.miles_ref === 'string' || typeof booking.miles_ref === 'number' ? squeeze(String(booking.miles_ref)) : '';
  const identity = NUMBER.test(reference) && reference !== number ? { canonical_tracking_number: reference } : {};
  const worded = current ? wording(current) : null;

  if (!events.length) {
    // A booking without milestones: the page shows its latest status alone.
    const set = latestStatus && latestStatus.created_at != null ? readClock(latestStatus.created_at) : {};
    return {
      status: worded ? languageStageStatus(worded.stage) : 'unknown',
      ...(worded ? { current_stage: worded.stage, current_stage_source: worded.source } : {}),
      last_status_text: current,
      last_update: set.time ?? null,
      ...(set.local_time ? { last_update_local: set.local_time } : {}),
      expected_delivery: null,
      ...destination,
      ...identity,
      summary_only: true,
      events,
    };
  }

  // Newest first, by instant or wall clock as each milestone gives it; the reply's order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  // The booking's latest status is its state; the milestones lead when its wording names no stage.
  const stage = worded?.stage ?? (lead?.stage as Stage | undefined);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: worded ? worded.source : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: current || latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...destination,
    ...identity,
    events,
  };
}
