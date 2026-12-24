/**
 * MyIB, International Bridge's tracker. Its page asks `tracking.myib.com/api/tracking/events`
 * with one `reference` per number and gets a list with one entry per number: the number as it
 * was asked (`packageReference`), `success` and, without success, a `message` ("Package not
 * found."). A found entry has its `events`, the oldest first, each with a `status` (a numeric
 * `id` and a `name`), a `time` (`utc` and the facility's `local` clock), a `location` (`city`,
 * `state`, `zip`, `country`) and a `comment` the page shows under a final status. The entry also
 * carries the estimated delivery (`edd`), its own codes for the parcel and a contact facility.
 *
 * The page puts a status that shares its time with the one after it in order, cuts the history
 * after its last final status and drops an early delivery a later final status replaces. The
 * adapter does the same. Of the comments it reads the delivery's, which says where the parcel was
 * left, and of the codes the USPS number of the last leg. The contact facility is not read.
 */
import { DateTime, FixedOffsetZone } from 'luxon';
import { uspsPackageIdentifier } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { readReturnLeg } from '../../core/status/returnLeg.js';
import { explicitOffsetTime, isoTime, type ParsedTime } from '../../core/time/index.js';
import { cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { isMyibReturnStep, myibStage, statusMap } from './status.js';

export const PROVIDER = 'International Bridge';
// One parcel's history is a few kilobytes.
export const MYIB_MAX_BYTES = 512 * 1024;
// The page asks for up to 35 numbers at once.
const MAX_PACKAGES = 35;
const MAX_EVENTS = 500;
// No published layout: International Bridge's numbers, merchants' order numbers and the last leg's
// USPS numbers. The page takes letters, digits and hyphens.
const NUMBER = /^(?=[A-Za-z-]*\d)[A-Za-z0-9-]{4,40}$/;
const NOT_FOUND = /^package not found\.?$/i;
// The page's final statuses, after which it shows nothing, and its statuses that stop the estimate.
const FINAL_NAMES: ReadonlySet<string> = new Set(['DAMAGED', 'DELIVERED', 'NOT MAILABLE', 'DEAD MAIL / DISPOSED BY POST OFFICE']);
const STOP_THE_CLOCK: ReadonlySet<string> = new Set([
  'DELIVERED', 'DELIVERED TO AGENT FOR FINAL DELIVERY', 'DELIVERED TO RECIPIENT BY AGENT', 'PREDICTIVE: DELIVERED',
  'NOTICE LEFT', 'WRONG ADDRESS', 'RETURN TO SENDER', 'REFUSED', 'MOVED', 'DAMAGED', 'FORWARDED', 'UNDELIVERABLE AS ADDRESSED',
  'NOT MAILABLE', 'AVAILABLE FOR PICKUP', 'DEAD MAIL / DISPOSED BY POST OFFICE', 'DELIVERY EXCEPTION ANIMAL INTERFERENCE',
  'NO ACCESS', 'HELD AT POST OFFICE', 'PICKED UP BY USPS', 'RESCHEDULED TO NEXT DELIVERY DAY',
]);
// The status ids the page reads: a delivery, and two it puts in order when they share a time.
const DELIVERY_ID = 1;
const SWAPPED_FIRST = 254;
const SWAPPED_SECOND = 28;
const FINAL_STAGES: ReadonlySet<Stage> = new Set(['delivered', 'returned', 'exception']);
const HOME_COUNTRY = /^(?:US|USA|UNITED STATES(?: OF AMERICA)?)$/i;
// A web page in place of the reply: a block page or the tracker's own page.
const PAGE = /^\s*</;
const DAY = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/;

const text = (value: unknown, max = 120): string => cleanScalar(value, max);
const sameNumber = (reference: unknown, number: string): boolean =>
  text(reference, 64).replace(/\s+/gu, '').toUpperCase() === number.toUpperCase();

/** A MyIB number as typed, without spaces: a merchant's order number may keep its case. */
export function normalizeMyibNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

interface Row {
  id: number | null;
  name: string;
  utc: string;
  time: ParsedTime;
  location: unknown;
  comment: string;
}

/**
 * The scan's instant from its UTC clock, an offset-less one read as UTC, shown at the facility's
 * offset when its local clock differs from the UTC one by a whole offset.
 */
function instantOf(time: Record<string, unknown>): ParsedTime | null {
  const utc = isoTime(text(time.utc, 40), 'utc', 40);
  const local = text(time.local, 40);
  if (!utc || !local) return utc;
  const stated = explicitOffsetTime(local, 40);
  if (stated) return Math.abs(stated.timestamp - utc.timestamp) < 1000 ? stated : utc;
  const wall = DateTime.fromISO(local, { zone: 'utc' });
  if (!wall.isValid) return utc;
  const minutes = Math.round((wall.toMillis() - utc.timestamp) / 60_000);
  if (minutes % 15 !== 0 || Math.abs(minutes) > 14 * 60 || Math.abs(wall.toMillis() - utc.timestamp - minutes * 60_000) >= 1000) return utc;
  const iso = DateTime.fromMillis(utc.timestamp, { zone: FixedOffsetZone.instance(minutes) }).toISO({ suppressMilliseconds: true });
  return iso ? { iso, timestamp: utc.timestamp } : utc;
}

/** "City, ST zip", and the country abroad. */
function placeOf(location: unknown): string {
  if (!isRecord(location)) return '';
  const region = [text(location.state, 30), text(location.zip, 12)].filter(Boolean).join(' ');
  const country = text(location.country, 40);
  return [text(location.city, 60), region, country && !HOME_COUNTRY.test(country) ? country : ''].filter(Boolean).join(', ');
}

function rowOf(event: unknown): Row {
  if (!isRecord(event) || !isRecord(event.status) || !isRecord(event.time)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
  const name = text(event.status.name, 200);
  const time = instantOf(event.time);
  if (!name || !time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an event without its status or time`);
  const id = typeof event.status.id === 'number' ? event.status.id : null;
  return { id, name, utc: text(event.time.utc, 40), time, location: event.location, comment: text(event.comment, 200) };
}

/** The index of the last row after `from` that passes, or -1. */
function lastIndex(rows: readonly Row[], test: (row: Row) => boolean, from = -1): number {
  for (let index = rows.length - 1; index > from; index -= 1) if (test(rows[index]!)) return index;
  return -1;
}

/** The history as the page shows it, oldest first. */
function asThePageShows(rows: Row[]): Row[] {
  const ordered = [...rows];
  for (let index = 0; index < ordered.length - 1; index += 1) {
    const [first, second] = [ordered[index]!, ordered[index + 1]!];
    if (first.id === SWAPPED_FIRST && second.id === SWAPPED_SECOND && first.utc === second.utc) {
      [ordered[index], ordered[index + 1]] = [second, first];
    }
  }
  const final = (row: Row) => FINAL_NAMES.has(row.name.toUpperCase());
  const last = lastIndex(ordered, final);
  const shown = last === -1 ? ordered : ordered.slice(0, last + 1);
  const delivery = shown.findIndex((row) => row.id === DELIVERY_ID && row.name.toUpperCase() === 'DELIVERED');
  if (delivery === -1) return shown;
  const later = lastIndex(shown, final, delivery);
  return later === -1 ? shown : [...shown.slice(0, delivery), ...shown.slice(delivery + 1, later + 1)];
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (PAGE.test(body)) throw new TransportError(PROVIDER, `${PROVIDER} answered with a page instead of its tracking reply`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
}

/** The estimated delivery's day as written, unless the latest status stops the estimate. */
function estimateOf(entry: Record<string, unknown>, latest: Row, stage: Stage | undefined): string | null {
  if ((stage && FINAL_STAGES.has(stage)) || STOP_THE_CLOCK.has(latest.name.toUpperCase())) return null;
  const match = DAY.exec(text(entry.edd, 40));
  if (!match) return null;
  const day = DateTime.fromObject({ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }, { zone: 'utc' });
  return day.isValid ? match[0].slice(0, 10) : null;
}

/** MyIB's reply for one number, bound to the whole number asked. */
export function parseMyibReply(body: string, raw: string): CarrierResult {
  const number = normalizeMyibNumber(raw);
  const payload = parseJson(body);
  // The route's refusal of a request it cannot read: `{"error": "Invalid events query parameter. …"}`.
  if (isRecord(payload) && payload.error !== undefined) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(payload) || payload.length > MAX_PACKAGES) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without its packages`);
  if (!payload.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without a package`);
  for (const entry of payload) {
    if (!isRecord(entry) || typeof entry.success !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid package`);
  }
  const entries = payload as Record<string, unknown>[];
  const own = entries.filter((entry) => sameNumber(entry.packageReference, number));
  if (!own.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const found = own.filter((entry) => entry.success === true);
  if (found.length > 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} found several packages for the number`, { reason: 'several_parcels' });
  if (!found.length) {
    if (own.every((entry) => NOT_FOUND.test(text(entry.message, 200)))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const entry = found[0]!;

  if (entry.events === undefined || entry.events === null || (Array.isArray(entry.events) && !entry.events.length)) {
    throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the package without an event`, { reason: 'listed' });
  }
  if (!Array.isArray(entry.events) || entry.events.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const rows = asThePageShows(entry.events.map(rowOf));
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const order: { event: CarrierEvent; at: number; index: number }[] = [];
  rows.forEach((row, index) => {
    const location = placeOf(row.location);
    const key = JSON.stringify([row.time.timestamp, row.name, location]);
    if (seen.has(key)) return;
    seen.add(key);
    const staged = myibStage(row.name);
    const event: CarrierEvent = { time: row.time.iso, description: row.name, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
      ...(isMyibReturnStep(row.name) ? { return_state: 'under_way' as const } : {}) };
    order.push({ event, at: row.time.timestamp, index });
  });
  // Newest first; statuses at the same time keep the page's order, the later one first.
  events.push(...order.sort((a, b) => b.at - a.at || b.index - a.index).map(({ event }) => event));
  // The steps after a return's first are its way back, and a delivery there is the sender's.
  readReturnLeg(events, (event) => event.return_state === 'under_way');

  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const newest = events[0]!;
  const note = stage === 'delivered' ? [...rows].reverse().find((row) => row.comment && myibStage(row.name)?.stage === 'delivered')?.comment : undefined;
  const usps = uspsPackageIdentifier(text(entry.currentTrackingCode, 60));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: estimateOf(entry, rows[rows.length - 1]!, stage),
    delivered_at: stage === 'delivered' ? lead!.time! : null,
    ...(note ? { delivery_note: note } : {}),
    ...(usps && usps !== number ? { delivery_carrier: 'usps', delivery_tracking_number: usps } : {}),
    events,
  };
}
