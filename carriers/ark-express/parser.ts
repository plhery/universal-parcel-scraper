/**
 * ARK Express's order search, `www.arkexpress.com.au/searchOrder?orderNo=…`, draws each order's
 * answer on the server: a head with the waybill, the recipient's part-masked name, the Chinese
 * courier's number, ARK's own state, then a table of rows oldest first, each a wall clock to the
 * minute, a sentence and a place. ARK's own rows read in Chinese and English; the Chinese courier's
 * are quoted with its couriers' names, phones and a parcel point's address. For a number it does not
 * find, the order's block only reads 订单不存在或系统忙导致查询失败 ("the order does not exist, or the
 * system is busy").
 *
 * The reader keeps each row's clock, its sentence less the asides in brackets, the couriers' names
 * and any clause that names a person, a phone or an address or begins with advice, and its place: the
 * city a Chinese courier's row begins with, else the row's place without phones. It leaves out the
 * whole head.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { arkStage, statusMap } from './status.js';

export const PROVIDER = 'ARK Express';
export const ARK_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// AS and thirteen digits, or AP, seven digits and AU, on its waybills; the search takes any code.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const MISSING = '订单不存在或系统忙';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const ORDER = /<em>\s*订单号[:：]\s*<\/em>\s*<span>([^<]{0,80})<\/span>/g;
const ROW = /<tr\b[^>]*>\s*<td>\s*<i\b[^>]*><\/i>\s*<span>([^<]{0,40})<\/span>\s*<\/td>\s*<td>\s*<span>([^<]{0,4000})<\/span>\s*<\/td>\s*<td>\s*<span>([^<]{0,400})<\/span>/gi;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d))?$/;
// A clause that names or reaches a person, a phone or an address.
const CONTACT = /电话|电联|手机|热线|投诉|联系|地址|快递员|业务员|派件员|派送员|配送员|司机[:：]|签收人|代收人|收件人[:：]|(?<!\d)\d{5,}|\d{3}\*{2,}\d{2,}/u;
const CITY = /^【([^【】]{1,30})】/u;
// The scans its sentences are built around.
const SCANS = /Parcel information lodged|进入方舟速递处理中心|已向海关预申报|抵达机场|航班起飞|开始清关|清关进行中|已揽收|已到达|已离开|长途运输中|正在为您派送|已暂存|代为保管|已签收/u;

/** An ARK Express number, without spaces or hyphens. */
export function normalizeArkNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

/** Text without bracketed asides, a branch's courier or a courier's name. */
function withoutAsides(value: string): string {
  let text = value;
  // Innermost first, as a parcel point's hotline sits inside its address.
  for (let pass = 0; pass < 4; pass += 1) text = text.replace(/[(（][^()（）]{0,300}[)）]/gu, '');
  return text.replace(/\[[^\]]{0,80}\]/gu, '').replace(/【[^【】]{0,120}\d{5,}[^【】]{0,120}】/gu, '')
    .replace(/(公司|分部|网点|站点|门店|部)[-－][一-龥·]{1,5}(?=[\s,，;；。]|$)/gu, '$1')
    .replace(/(?:快递员|业务员|派件员|派送员|配送员)[:：]?\s*[一-龥·]{1,5}(?=[\s,，;；。]|$)/gu, '');
}

/**
 * A row's sentence without its bracketed asides, the couriers' names, and the clauses that name a
 * person, a phone or an address or begin with advice.
 */
export function arkWording(value: string): string {
  const kept: string[] = [];
  for (const clause of withoutAsides(value).split(/(?<=[，,；;。！!])(?![^【】]*】)/u)) {
    const words = clause.trim();
    if (!words || /^[,，;；。]+$/u.test(words) || words.startsWith('如') || CONTACT.test(words)) continue;
    kept.push(words);
  }
  return clean(kept.join(''), 300).replace(/^[\s,，;；:：。]+|[\s,，;；:：。]+$/gu, '').replace(/\s+/gu, ' ');
}

/** A row's place, without phones. */
function arkPlace(value: string): string | undefined {
  const place = clean(withoutAsides(value), 120).trim();
  return place && !/\d{5,}/u.test(place) ? place : undefined;
}

/** The order's rows, newest first. */
export function parseArkPage(html: string, raw: string): CarrierResult {
  const number = normalizeArkNumber(raw);
  const orders = [...html.matchAll(ORDER)].map((match) => normalizeTrackingNumber(textFromHtml(match[1]!, 80)));
  if (!orders.length) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without an order`);
  }
  const index = orders.indexOf(number);
  if (index < 0) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another order`);
  const start = html.search(new RegExp(`<div\\b[^>]*\\bid="tracks${index}"`));
  if (start < 0) throw new SchemaError(PROVIDER, `${PROVIDER} returned an order without its block`);
  const next = html.slice(start + 1).search(/<div\b[^>]*\bid="tracks\d+"/);
  const block = next < 0 ? html.slice(start) : html.slice(start, start + 1 + next);

  const rows = [...block.matchAll(ROW)];
  if (!rows.length) {
    // It says so alike for an order it does not hold and for a failed search.
    if (block.includes(MISSING)) throw new IndeterminateError(PROVIDER, `${PROVIDER} does not show this order`, { reason: 'portal_not_found' });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an order without rows`);
  }
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many rows`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const [, stamp, sentence, site] of rows) {
    const clock = CLOCK.exec(textFromHtml(stamp!, 40));
    const date = clock && calendarDay(+clock[1]!, +clock[2]!, +clock[3]!);
    if (!clock || !date) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const description = arkWording(textFromHtml(sentence!, 4000));
    if (!description) continue;
    const code = SCANS.exec(description.replace(/【[^】]*】/gu, ''))?.[0];
    const staged = arkStage(code, description);
    // The Chinese courier's rows begin with their city, and their place names the next stop on a departure.
    const city = CITY.exec(description)?.[1]?.trim();
    const location = city ? (city === '代收点' ? undefined : city) : arkPlace(textFromHtml(site!, 400));
    const event: CarrierEvent = { local_time: `${date}T${clock[4]}:${clock[5] ?? '00'}`, description,
      ...(code ? { provider_code: code } : {}), ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    const key = JSON.stringify(event);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned rows without wording`);

  // The rows come oldest first; rows on one clock keep their order.
  const position = new Map(events.map((event, order) => [event, order]));
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!) || position.get(b)! - position.get(a)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
