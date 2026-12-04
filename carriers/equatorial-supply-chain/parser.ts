/**
 * Equatorial Supply Chain's tracker. The query page at chidaogroup.com asks the firm's ERP,
 * `erp.api.jiwangyun.com/tms/tracking/getTracking?key=&number=`, with the key its script carries, and lists the
 * scans of the first entry: their time, wording and place. The reply is one entry per number asked: the number, a
 * `code` and its `message`, the onward channel and number, the countries, the parcel's status and the scans
 * (`events`). Code 404 "NoData" is its answer for a number it holds nothing under.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Equatorial Supply Chain';
export const CARRIER = 'equatorial-supply-chain';
export const EQUATORIAL_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The site gives no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const ONWARD = /^[A-Z0-9]{4,40}$/;
// A time with its offset, kept as stated.
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;
// A wall clock without an offset: the routes cross several countries, so no zone is assumed for it.
const WALL = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
const FOUND = 200;
const UNKNOWN = 404;

/** The firm's status words are not known, so scans are staged by the shared wording rules. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** An Equatorial Supply Chain number, upper case and without spaces. */
export function normalizeEquatorialNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

interface Clock { time?: string; timestamp?: number; local?: string }

/** A scan's clock: an instant when it states its offset, else its wall clock alone. */
function clockOf(value: unknown, readAt: number): Clock {
  const raw = text(value, 40);
  if (INSTANT.test(raw)) {
    const instant = explicitOffsetTime(raw);
    if (!instant) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    return { time: instant.iso, timestamp: instant.timestamp };
  }
  const match = WALL.exec(raw);
  const local = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  // Read in UTC only to check the calendar: a clock that does not read back unchanged is not one.
  const parsed = local ? isoTime(local, 'UTC') : null;
  if (!parsed || parsed.iso.slice(0, 19) !== local || parsed.timestamp > readAt + 14 * 3_600_000 + CLOCK_SKEW_MS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  }
  return { local };
}

/** The parcel for one number: its scans newest first, staged by the shared wording rules, and its onward number. */
export function parseEquatorialReply(body: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeEquatorialNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  // A refused request (a missing key) comes back as the ERP's `{success: false}` envelope.
  if (isRecord(reply) && reply.success === false) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(reply) || !reply.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const entries = reply as Record<string, unknown>[];
  // A wrong key is answered with one entry without a number.
  if (entries.length === 1 && entries[0]!.number == null && entries[0]!.code === 405) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the tracking key`);
  }
  const named = entries.filter((entry) => typeof entry.number === 'string' && normalizeTrackingNumber(entry.number) === number);
  if (named.length !== 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for numbers that are not the one asked`);
  const parcel = named[0]!;
  if (parcel.code === UNKNOWN) throw new NotFoundError(PROVIDER, `${PROVIDER} has no data for this number`);
  if (parcel.code === 429) throw new RateLimitedError(PROVIDER);
  if (parcel.code !== FOUND) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  const scans = parcel.events ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const read: { order: number | string; index: number; event: CarrierEvent }[] = [];
  for (const [index, scan] of scans.entries()) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.content, 300);
    if (!description) continue;
    const clock = clockOf(scan.time, readAt);
    const location = text(scan.location, 160);
    const code = text(scan.status, 40);
    const key = JSON.stringify([clock.time ?? clock.local, description, location, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    read.push({ order: clock.timestamp ?? clock.local!, index, event: {
      ...(clock.time ? { time: clock.time } : { local_time: clock.local }),
      description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}),
    } });
  }
  if (!read.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without a scan`, { reason: 'listed' });

  // Newest first: by instant when every scan states one, else by wall clock; the reply's order breaks ties.
  const instants = read.every((row) => typeof row.order === 'number');
  const events = read.sort((a, b) => {
    const left = instants ? a.order : a.event.time ?? a.event.local_time!;
    const right = instants ? b.order : b.event.time ?? b.event.local_time!;
    return left < right ? 1 : left > right ? -1 : a.index - b.index;
  }).map((row) => row.event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const onward = normalizeTrackingNumber(text(parcel.oriNumber, 64));
  const country = text(parcel.destCountry, 8).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(stage === 'delivered' && latest === lead && latest.time ? { delivered_at: latest.time } : {}),
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(ONWARD.test(onward) && onward !== number ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
