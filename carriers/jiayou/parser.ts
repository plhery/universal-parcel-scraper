import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { canadaProvinceTimeZone, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import type { ZoneBasis } from '../../places/clocks.js';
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
// JiaYou's own system files this row, on China's clock, without a place.
const OWN_DATA = /^Parcel data received\b/i;
const NB_DATA = /\bgenerated in NB system$/;
// Canada Post's notice of the sender's data, copied with its own digits, which are Toronto's.
const CANADA_POST_DATA = /^Electronic information submitted by shipper\.?$/i;
// The border's approval of the parcel's data, which names Canada alone and comes before the flight lands.
const BORDER_DATA = /\bapproved by CBSA$/i;
// UniUni's and Neighbour Express's own wordings. A notice in lower case is a copy on the clock of a Canadian province.
const PARTNER_SYSTEM = /^Shipping information received\. Your parcel\b|\bgenerated in NB system$/;
// The clocks a notice without a place is written on: China's, UTC, and those of Canada's provinces by their offset.
const NOTICE_CLOCKS = [CHINA, 'UTC', 'Etc/GMT+5', 'Etc/GMT+4', 'Etc/GMT+6', 'Etc/GMT+7', 'Etc/GMT+8', 'Etc/GMT+3'];
const NOTICE_LAG_MS = 60_000;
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
 * clock (a flight booked from China is written so on China's) and keeps its wall clock alone, but the border's approval of
 * the parcel's data (`settleApproval`). JiaYou's data row names no place and is on China's clock; Neighbour Express's,
 * which names its own depot, and Canada Post's, which names no place, are on Toronto's.
 */
function clockOf(location: string, description: string): { zone: string; basis: string } | null {
  if (!location && OWN_DATA.test(description)) return { zone: CHINA, basis: 'carrier' };
  if ((!location && CANADA_POST_DATA.test(description)) || (location && NB_DATA.test(description))) return { zone: 'America/Toronto', basis: 'carrier' };
  const zone = zoneOf(location);
  return zone ? { zone, basis: 'place' } : null;
}

function zoneOf(location: string): string | null {
  if (CHINESE_PLACE.test(location)) return CHINA;
  if (/^Hong Kong$/i.test(location)) return 'Asia/Hong_Kong';
  if (/^Toronto$/i.test(location)) return 'America/Toronto';
  if (/^Vancouver$/i.test(location)) return 'America/Vancouver';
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

/**
 * Dates the partners' notices without a place. A partner is told of the parcel seconds after JiaYou writes a row of its
 * own, so the clock that puts a notice beside such a row is the notice's. Without one, a notice in the partner's own
 * wording is on UTC, as UniUni's tracker dates it; the same notice on two clocks says nothing of which is which.
 */
function settleNotices(events: readonly CarrierEvent[], readAt: number): void {
  const own = events.filter((event) => event.time_zone === CHINA).map((event) => Date.parse(event.time!));
  const notices = events.filter((event) => !event.time && !event.location && PRE_ALERT.test(event.description!));
  const readings = notices.map((notice) => NOTICE_CLOCKS.find((zone) => {
    const at = isoTime(notice.local_time, zone)!.timestamp;
    return own.some((written) => Math.abs(at - written) <= NOTICE_LAG_MS);
  }));
  notices.forEach((notice, index) => {
    const beside = readings[index];
    const minute = notice.local_time!.slice(-5);
    const twice = notices.some((other, at) => at !== index && !readings[at] && other.local_time!.endsWith(minute));
    const zone = beside ?? (!twice && PARTNER_SYSTEM.test(notice.description!) ? 'UTC' : undefined);
    const instant = zone ? isoTime(notice.local_time, zone)! : null;
    if (!instant || instant.timestamp > readAt + CLOCK_SKEW_MS) return;
    Object.assign(notice, { time: instant.iso, time_zone: zone, time_zone_basis: beside ? 'neighbour' : 'carrier' });
  });
}

/**
 * Dates the border's approval of the parcel's data on the clock of the city in Canada where the parcel lands: the first row
 * after it that names one. The parcel is still abroad then, so no scan beside it says which of Canada's clocks it is on.
 * The rows are oldest first.
 */
function settleApproval(events: readonly CarrierEvent[], readAt: number): void {
  events.forEach((approval, index) => {
    if (approval.time || !BORDER_DATA.test(approval.description!)) return;
    const landed = events.slice(index + 1).find((event) => event.time_zone_basis === 'place' && event.time_zone!.startsWith('America/'));
    const instant = landed ? isoTime(approval.local_time, landed.time_zone!) : null;
    if (!instant || instant.timestamp > readAt + CLOCK_SKEW_MS) return;
    Object.assign(approval, { time: instant.iso, time_zone: landed!.time_zone, time_zone_basis: 'neighbour' });
  });
}

/**
 * The clocks of the rows of a copy of JiaYou's history, listed newest first, as this parser reads JiaYou's own. Null for
 * a row that keeps its wall clock alone. 17TRACK labels every row with China's offset, those in Canada included.
 */
export function jiayouCopyClocks(rows: readonly { local: string | null; place: string; description: string }[],
  readAt: number): readonly ({ zone: string; basis: ZoneBasis } | null)[] {
  const events = rows.map(({ local: written, place, description }): CarrierEvent => {
    // A day the calendar lacks is no clock: the copy's reader refuses that row itself.
    const local = isoTime(written, 'UTC') ? written : null;
    const named = NO_PLACE.test(place) ? '' : place.trim();
    const clock = clockOf(named, description);
    const instant = local && clock ? isoTime(local, clock.zone) : null;
    return { description, ...(local ? { local_time: local } : {}), ...(named ? { location: named } : {}),
      ...(instant ? { time: instant.iso, time_zone: clock!.zone, time_zone_basis: clock!.basis } : {}) };
  });
  const dated = events.filter((event) => event.local_time).reverse();
  settleNotices(dated, readAt);
  settleApproval(dated, readAt);
  return events.map((event) => event.time && event.time_zone && event.time_zone_basis ? { zone: event.time_zone, basis: event.time_zone_basis as ZoneBasis } : null);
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
    const named = place && !NO_PLACE.test(place) ? place : '';
    // The border's office, not the parcel's place: it is still abroad.
    const location = BORDER_DATA.test(description) ? '' : named;
    const key = JSON.stringify([local, named, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const clock = clockOf(named, description);
    // A row dated after the lookup on every clock of the line, China's being the earliest, is left out.
    const instant = isoTime(local, clock?.zone ?? CHINA)!;
    if (instant.timestamp > readAt + CLOCK_SKEW_MS) continue;
    const staged = jiayouStage(description);
    events.push({
      ...(clock ? { time: instant.iso, time_zone: clock.zone, time_zone_basis: clock.basis } : {}),
      local_time: local,
      ...(location ? { location } : {}),
      description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    });
  }
  settleNotices(events, readAt);
  settleApproval(events, readAt);
  // Newest first: the reply lists the rows oldest first, the partners' copied rows where they were written.
  return events.reverse();
}

const PARTNERS: readonly (readonly [RegExp, string])[] = [[/\buniuni\b/i, 'uniuni'], [/\bNB\b/, 'neighbour-express'],
  [/\bCanada Post\b/i, 'canada-post']];
const partnersIn = (description: string) => PARTNERS.filter(([name]) => name.test(description)).map(([, id]) => id);
// The number a parcel gets for its last mile. UniUni's is another of JiaYou's references; Canada Post's, sixteen digits.
const ASSIGNED = /^New tracking number assigned:?\s*(\d{16})\.?$/i;

/**
 * The partner that delivers in Canada: the one the newest row of its own names, else Canada Post when JiaYou assigns
 * the parcel one of its numbers, else the one a notice says expects the parcel when the notices name only one. UniUni
 * and Neighbour Express track the parcel under JiaYou's number, Canada Post under the one assigned.
 */
function deliveryCarrier(events: readonly CarrierEvent[]): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const assigned = events.map((event) => ASSIGNED.exec(event.description!)?.[1]).find(Boolean);
  const partner = (carrier: string | undefined) => (!carrier ? {}
    : { delivery_carrier: carrier, ...(carrier === 'canada-post' && assigned ? { delivery_tracking_number: assigned } : {}) });
  for (const event of events) {
    if (PRE_ALERT.test(event.description!)) continue;
    const named = partnersIn(event.description!);
    if (named.length === 1) return partner(named[0]);
  }
  if (assigned) return partner('canada-post');
  const alerted = new Set(events.filter((event) => PRE_ALERT.test(event.description!)).flatMap((event) => partnersIn(event.description!)));
  return partner(alerted.size === 1 ? [...alerted][0] : undefined);
}

/** Canada, where all of JiaYou's parcels go, once a row of this one names a place or the border there, or a Canadian partner is known. */
function destination(events: readonly CarrierEvent[], partner: CarrierResult['delivery_carrier']): Pick<CarrierResult, 'destination_country'> {
  const named = events.some(({ location = '', description }) => BORDER_DATA.test(description!) || /\bCanada\b|^(?:Toronto|Vancouver)$/i.test(location) || PROVINCE.test(location));
  return partner || named ? { destination_country: 'CA' } : {};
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
    ...destination(events, partner.delivery_carrier),
    ...partner,
    events,
  };
}
