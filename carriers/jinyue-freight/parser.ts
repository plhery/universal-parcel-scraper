/**
 * Jinyue Freight's tracker. The tracking page at jinyuefreight.com/track asks
 * `/prod-api/front/track/public/query?no=&lang=` and shows `data`: the customer, waybill and onward numbers, the
 * destination, the dates, the status key and the scans (`timeline`: `status` or `description`, `time` or `date`,
 * `location` or `remark`). A number it holds nothing under is answered code 500 "未找到相关运单信息".
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { chineseCountryCode } from '../linhan/countries.js';
import { isRecord } from '../../core/types.js';
import { isJinyueKey, isJinyueReturning, jinyueStage, statusMap } from './status.js';

export const PROVIDER = 'Jinyue Freight';
export const CARRIER = 'jinyue-freight';
export const JINYUE_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The site gives no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const ONWARD = /^[A-Z0-9]{4,40}$/;
// The tracker's answer for a number it holds nothing under.
const UNKNOWN = /^未找到相关运单信息/;
// A time with its offset, kept as stated.
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;
// A wall clock without an offset, or a date alone: the lanes cross several countries, so no zone is assumed for it.
const WALL = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2}))?(?:\.\d+)?)?$/;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** A Jinyue number, upper case and without spaces, as the tracking page sends it. */
export function normalizeJinyueNumber(raw: string): string {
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
  const local = match ? (match[2] ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : match[1]!) : '';
  // Read in UTC only to check the calendar: a clock that does not read back unchanged is not one.
  const parsed = local ? isoTime(local.length === 10 ? `${local}T00:00:00` : local, 'UTC') : null;
  if (!parsed || parsed.iso.slice(0, local.length) !== local || parsed.timestamp > readAt + 14 * 3_600_000 + CLOCK_SKEW_MS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  }
  return { local };
}

/** The day the shipment is expected, when it is a real one. */
function expectedDay(value: unknown): string | null {
  const day = /^\d{4}-\d{2}-\d{2}(?=$|[ T])/.exec(text(value, 40))?.[0];
  return day && isoTime(`${day}T00:00:00`, 'UTC')?.iso.slice(0, 10) === day ? day : null;
}

/** Where the shipment goes, "美国 洛杉矶" or a country alone: its country when the first word names one, and the place. */
function destinationOf(value: unknown): Pick<CarrierResult, 'destination_country' | 'receiver_address'> {
  const place = text(value, 160);
  const country = chineseCountryCode(place) ?? chineseCountryCode(place.split(/[\s,，/-]+/u)[0]!);
  return { ...(country ? { destination_country: country } : {}), ...(place && !chineseCountryCode(place) ? { receiver_address: place } : {}) };
}

/** The shipment for one number: its scans newest first, staged by status key or wording, and its onward number. */
export function parseJinyueReply(body: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeJinyueNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.code !== 200) {
    const message = text(reply.msg, 200);
    if (reply.code === 500 && UNKNOWN.test(message)) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
    if (reply.code === 429) throw new RateLimitedError(PROVIDER);
    if (reply.code === 401 || reply.code === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest lookup`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  const shipment = reply.data;
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  // The page answers a customer, waybill or onward number; one of them must be the number asked.
  const numbers = [shipment.customerNo, shipment.waybillNo, shipment.trackNo].map((value) => normalizeTrackingNumber(text(value, 64)));
  if (!numbers.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const scans = shipment.timeline ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const read: { order: number | string; index: number; event: CarrierEvent }[] = [];
  for (const [index, scan] of scans.entries()) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    // The page heads a scan with its status, else its description; a status key is labelled, not shown.
    const status = text(scan.status, 300);
    const key = isJinyueKey(status) ? status : '';
    const description = (key ? '' : status) || text(scan.description, 300);
    if (!description) continue;
    const clock = clockOf(scan.time ?? scan.date, readAt);
    const location = text(scan.location, 160) || text(scan.remark, 160);
    const identity = JSON.stringify([clock.time ?? clock.local, description, location, key]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const staged = jinyueStage(key, description);
    read.push({ order: clock.timestamp ?? clock.local!, index, event: {
      ...(clock.time ? { time: clock.time } : { local_time: clock.local }),
      description, ...(location ? { location } : {}), ...(key ? { provider_code: key } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
      ...(isJinyueReturning(key) ? { return_state: 'under_way' as const } : {}),
    } });
  }
  if (!read.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the shipment without a scan`, { reason: 'listed' });

  // Newest first: by instant when every scan states one, else by wall clock; the reply's order breaks ties.
  const instants = read.every((row) => typeof row.order === 'number');
  const events = read.sort((a, b) => {
    const left = instants ? a.order : a.event.time ?? a.event.local_time!;
    const right = instants ? b.order : b.event.time ?? b.event.local_time!;
    return left < right ? 1 : left > right ? -1 : a.index - b.index;
  }).map((row) => row.event);
  const latest = events[0]!;
  // The shipment's own status key leads; without a mapped one, the newest scan that moves the shipment does.
  const summaryKey = text(shipment.status, 40);
  const summary = statusMap.stage(summaryKey, text(shipment.statusDescription, 300));
  const lead = leadingScan(events, statusMap);
  const stage = summary ?? lead?.stage as Stage | undefined;
  const onward = normalizeTrackingNumber(text(shipment.trackNo, 64));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: summary ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(stage === 'delivered' && latest.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    expected_delivery: stage === 'delivered' || stage === 'returned' ? null : expectedDay(shipment.estDelivery),
    ...destinationOf(shipment.destination),
    ...(ONWARD.test(onward) && onward !== number ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
