import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { canadaProvinceTimeZone, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { jiayouStage, statusMap } from './status.js';

export const PROVIDER = 'JiaYou Express';
export const CARRIER = 'jiayou';
// One waybill's rows are a few kilobytes.
export const JIAYOU_MAX_BYTES = 256 * 1024;
// Letters and digits with a digit: the tracker takes JiaYou's numbers and the shippers' own references.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// The tracker's answers to a misread picture and to an expired one: each takes a new picture.
const CODE_REFUSED = /验证码(?:错误|过期)/u;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_waf_|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const CHINA = 'Asia/Shanghai';
// A Canadian place as the delivery partners write it: a town, its province and sometimes the country.
const PROVINCE = /(?:^|\s)(AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT)(?:\s+Canada)?$/;
const CHINESE_PLACE = /^(?:China|Dongguan|Guangzhou|Shanghai|Shenzhen|Yiwu)$/i;
// The delivery partners' data rows, which name a system rather than a place.
const NO_PLACE = /data center/i;
// The partners' notices that they expect the parcel, written before either has it.
const PRE_ALERT = /^shipping information received\b|\bgenerated in NB system$/i;
const MAX_ROWS = 300;

/** A number for JiaYou's tracker, upper case, without spaces. */
export function normalizeJiayouNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'JiaYou Express numbers are 8 to 30 letters and digits');
  return number;
}

/** Whether a reply is the site's browser check rather than the tracker's answer. */
export function jiayouBrowserCheck(body: string): boolean {
  return CHALLENGE.test(body.slice(0, 64_000));
}

function payloadOf(body: string): unknown {
  const text = body.replace(/^\uFEFF/, '').trim();
  try {
    return JSON.parse(text);
  } catch (cause) {
    if (jiayouBrowserCheck(text)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
}

/** Whether the tracker refused the picture code: a misread or expired picture, which a new picture replaces. */
export function jiayouCodeRefused(body: string): boolean {
  try {
    const payload = payloadOf(body);
    return isRecord(payload) && payload.success === false && typeof payload.msg === 'string' && CODE_REFUSED.test(payload.msg);
  } catch {
    return false;
  }
}

/**
 * The clock a row is written on, by its place. JiaYou's rows in China name the country or the warehouse's town and
 * are on China's clock; Hong Kong's on Hong Kong's. The partners' rows in Canada name a town and its province and are
 * on that province's clock, and the rows at Toronto's airport name Toronto. A row that names only Canada is on either
 * clock (a flight booked from China is written so on China's), and the partners' data rows name no place: those keep
 * their wall clock alone.
 */
function zoneOf(location: string): string | null {
  if (CHINESE_PLACE.test(location)) return CHINA;
  if (/^Hong Kong$/i.test(location)) return 'Asia/Hong_Kong';
  if (/^Toronto$/i.test(location)) return 'America/Toronto';
  const province = PROVINCE.exec(location);
  return province ? canadaProvinceTimeZone(province[1]) : null;
}

function wallClock(value: unknown): string {
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  const local = match ? `${match[1]}T${match[2]}` : '';
  // Read in UTC only to check the calendar: a time that does not read back unchanged is not one.
  const parsed = local ? isoTime(local, 'UTC') : null;
  if (!parsed || parsed.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  return local;
}

function eventsOf(rows: readonly unknown[], readAt: number): CarrierEvent[] {
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const local = wallClock(row.pathTime);
    const description = clean(row.pathInfo, 300);
    if (!description) continue;
    const place = clean(row.pathLocation, 120);
    const location = place && !NO_PLACE.test(place) ? place : '';
    const key = JSON.stringify([local, location, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const zone = location ? zoneOf(location) : null;
    // A row dated after the lookup on every clock of the line, China's being the earliest, is left out.
    const instant = isoTime(local, zone ?? CHINA)!;
    if (instant.timestamp > readAt + CLOCK_SKEW_MS) continue;
    const staged = jiayouStage(description);
    events.push({
      ...(zone ? { time: instant.iso, time_zone: zone, time_zone_basis: 'place' } : {}),
      local_time: local,
      ...(location ? { location } : {}),
      description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    });
  }
  // Newest first: the reply lists the rows oldest first, the partners' copied rows where they were written.
  return events.reverse();
}

const PARTNERS: readonly (readonly [RegExp, string])[] = [[/\buniuni\b/i, 'uniuni'], [/\bNB\b/, 'neighbour-express']];
const partnersIn = (description: string) => PARTNERS.filter(([name]) => name.test(description)).map(([, id]) => id);

/**
 * The partner that delivers in Canada: the one the newest row of its own names, else the one a notice says expects
 * the parcel when the notices name only one. Both partners track the parcel under JiaYou's number.
 */
function deliveryCarrier(events: readonly CarrierEvent[]): string | undefined {
  for (const event of events) {
    if (PRE_ALERT.test(event.description!)) continue;
    const named = partnersIn(event.description!);
    if (named.length === 1) return named[0];
  }
  const alerted = new Set(events.filter((event) => PRE_ALERT.test(event.description!)).flatMap((event) => partnersIn(event.description!)));
  return alerted.size === 1 ? [...alerted][0] : undefined;
}

const sameNumber = (value: unknown) => (typeof value === 'string' ? value.toUpperCase().replace(/\s+/gu, '') : '');

/**
 * One parcel's history from `GET /api/track/getJyTrackLog`: `{success, code, msg, data}`, `data` an entry per number
 * asked with its rows in `fromDetail`. The entry read is the one whose `trackingNo` is the number asked; rows are
 * `{pathTime, pathLocation, pathInfo}` and leave their zone fields empty. An entry without rows is the tracker's
 * answer for a number it holds nothing under.
 */
export function parseJiayouReply(body: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeJiayouNumber(raw);
  const payload = payloadOf(body);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (payload.success !== true) {
    if (typeof payload.msg === 'string' && CODE_REFUSED.test(payload.msg)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the picture code`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  if (!Array.isArray(payload.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without its entries`);
  if (!payload.data.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without an entry for the number`);
  const named = payload.data.filter((entry) => isRecord(entry) && sameNumber(entry.trackingNo) === number) as Record<string, unknown>[];
  if (named.length !== 1) throw new SchemaError(PROVIDER, `${PROVIDER} answered for numbers that are not the one asked`);
  const rows = named[0]!.fromDetail;
  if (rows == null || (Array.isArray(rows) && !rows.length)) throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an entry with invalid rows`);
  const events = eventsOf(rows, readAt);
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without a row`, { reason: 'listed' });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const partner = deliveryCarrier(events);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(partner ? { delivery_carrier: partner } : {}),
    events,
  };
}
