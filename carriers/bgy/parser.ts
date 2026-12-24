import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/text.js';
import { bgyStage, statusMap } from './status.js';

export const PROVIDER = 'BGY';
export const CARRIER = 'bgy';
// The tracking page is about 14 kB.
export const BGY_MAX_BYTES = 512 * 1024;
// KJT and thirteen digits on the public sample; the form takes any waybill.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
// "2024-01-29 11:43:56": a wall clock without a zone, the scan's local time.
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const MAX_ROWS = 300;
const TRACKS = /<div id=["']tracks["']>([\s\S]{0,400000}?)(?:<script\b|$)/u;
// The summary: a row of headings, the first naming the product line in brackets, then a row of values.
const SUMMARY = /<div class=["']menu_track["']>\s*<ul>([\s\S]*?)<\/ul>\s*<ul>([\s\S]*?)<\/ul>\s*<\/div>/gu;
const HISTORY = /<div class=["']men_li["']>([\s\S]*?)<\/div>/u;
const LIST = /<ul\b[^>]*>([\s\S]*?)<\/ul>/gu;
const ITEM = /<li\b[^>]*>([\s\S]*?)<\/li>/gu;
const HEADINGS = ['转单号', '目的地', '当地时间', '最新状态', '收件人'];
const HISTORY_HEADINGS = ['日期', '位置', '追踪记录'];
// 运单号【美国专线1120P】: the waybill column, with the product line the waybill travels on.
const WAYBILL_HEADING = /^运单号【([^【】]{0,60})】$/u;
// A label after which a text names a person, an address or a phone. The text from there on is left out.
const PERSONAL = /(?:收件人|收货人|签收人|派件员|派送员|快递员|配送员|司机|联系电话|电话|手机|地址)\s*[:：]/u;
const PHONE = /(?<!\d)(?:1[3-9]\d{9}|0\d{2,3}-?\d{7,8})(?!\d)/u;

/** A waybill on BGY's tracker, without spaces or hyphens. */
export function normalizeBgyNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'BGY waybills are 6 to 30 letters and digits');
  return number;
}

/** A row's text or place without the person, address or phone it names. */
export function bgyText(text: string): string {
  const personal = PERSONAL.exec(text);
  const kept = (personal ? text.slice(0, personal.index) : text).replace(/[\s，,；;:：]+$/u, '').trim();
  return PHONE.test(kept) ? '' : kept;
}

const items = (html: string) => [...html.matchAll(ITEM)].map((item) => textFromHtml(item[1], 300));

interface Read {
  readonly local: string;
  readonly latest: boolean;
  readonly tie: number;
  readonly event: CarrierEvent & { local_time: string };
}

/**
 * BGY's history for one waybill, newest first: the tracking page's answer to its form, a summary row (the waybill's
 * reference, the onward number, the destination country, the latest clock and status, and the recipient) under a
 * heading naming the product line, then rows of a wall clock without a zone, a place and a text. The clocks are
 * each scan's local time, so each row keeps its wall clock alone. A found waybill's summary shows the shipper's
 * reference rather than the number asked; an unknown one shows the number asked with every other cell empty. The
 * reference is left out.
 */
export function parseBgy(html: string, raw: string): CarrierResult {
  const number = normalizeBgyNumber(raw);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const tracks = TRACKS.exec(html)?.[1];
  if (tracks === undefined) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tracking block`);
  const summaries = [...tracks.matchAll(SUMMARY)];
  if (!summaries.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without a waybill summary`);
  // One number asked gets one summary; more is an answer for several waybills, none of them known to be this one.
  if (summaries.length > 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for several waybills`);
  const [, headRow, valueRow] = summaries[0]!;
  const head = items(headRow!);
  const values = items(valueRow!);
  const product = WAYBILL_HEADING.exec(head[0] ?? '');
  if (!product || head.length !== 6 || values.length !== 6 || head.slice(1).some((label, index) => label !== HEADINGS[index])) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid waybill summary`);
  }
  const [reference, onward, destination, , latestStatus, recipient] = values as [string, string, string, string, string, string];
  const history = HISTORY.exec(tracks)?.[1];
  if (history === undefined) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its history list`);
  const [heading, ...rows] = [...history.matchAll(LIST)].map((list) => items(list[1]!));
  if (!heading || heading.join('|') !== HISTORY_HEADINGS.join('|') || rows.length > MAX_ROWS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  }
  if (!rows.length && values.slice(1).every((value) => !value) && !product[1]) {
    // The page's answer for a waybill it does not know repeats the number asked with every other cell empty.
    if (normalizeTrackingNumber(reference) === number) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  const seen = new Set<string>();
  const read: Read[] = [];
  for (const [index, cells] of rows.entries()) {
    if (cells.length !== 3) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const [clockText, placeText, text] = cells as [string, string, string];
    const clock = CLOCK.exec(clockText);
    const local = clock ? `${clock[1]}T${clock[2]}` : '';
    // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
    const checked = local ? isoTime(local, 'UTC') : null;
    if (!checked || checked.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const description = bgyText(text);
    if (!description) continue;
    const location = bgyText(placeText);
    const key = JSON.stringify([local, location, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = bgyStage(description);
    read.push({ local, latest: description === latestStatus, tie: index, event: {
      local_time: local, ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  const service = product[1]!.trim();
  const partner = normalizeTrackingNumber(onward);
  const country = destination === 'UK' ? 'GB' : destination;
  const details: Partial<CarrierResult> = {
    ...(service ? { service_name: service } : {}),
    ...(/\p{L}/u.test(recipient) ? { receiver_name: recipient } : {}),
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(/^[A-Z0-9]{8,40}$/.test(partner) && partner !== number ? { delivery_tracking_number: partner } : {}),
  };
  if (!read.length) throw new NoHistoryError(PROVIDER, 'BGY has no scans for the waybill yet', { reason: 'listed',
    ...(details.delivery_tracking_number ? { deliveryTrackingNumber: details.delivery_tracking_number } : {}) });
  // The page does not say which way its rows run: on equal clocks the row the summary names as the latest comes
  // first, then the one further along the page's own order.
  const ascending = read.length > 1 && read[0]!.local < read.at(-1)!.local;
  const events = read.sort((left, right) => right.local.localeCompare(left.local)
    || Number(right.latest) - Number(left.latest) || (ascending ? right.tie - left.tie : left.tie - right.tie))
    .map((entry) => entry.event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time,
    expected_delivery: null,
    ...details,
    events,
  };
}
