/**
 * Canada Air Express's waybill page, `main.air-gtc.cn/WaybillInfo.aspx?KeyWord=…`, draws a waybill's
 * rows on the server, in Chinese and again in English, oldest first: a date with its clock in an `h3`
 * and a sentence in a `dt`. It heads them with the waybill and lists the numbers the parcel goes by
 * (a pre-order and the delivery waybill). For a number it does not know, the page only alerts
 * 该单号不存在 ("this number does not exist") and sends the visitor home.
 *
 * The reader keeps each Chinese row's clock, its sentence and the place it names first. A store's
 * name loses what follows its hyphen, a customer's nickname, and any clause that names a courier or a
 * phone is taken out, into the result's own fields. The parcel's size stands above the rows.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { canadaAirStage, statusMap } from './status.js';

export const PROVIDER = 'Canada Air Express';
export const CANADA_AIR_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// G and eleven digits on its delivery waybills, digits on its pre-orders; the page takes any code.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const NOT_FOUND = /alert\(\s*['"]该单号不存在/u;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const CHINESE = /<div\b[^>]*class="demo cn"[^>]*>([\s\S]*?)(?=<div\b[^>]*class="demo en"|$)/i;
const HEAD = /<a\b[^>]*class="more-history"[^>]*>([^<]{1,80})<\/a>/i;
const CODES = /<span\b[^>]*class="fl ordercodetype"[^>]*>\s*<i\b[^>]*>[^<]{0,4}<\/i>\s*([^<]{1,80})<\/span>/gi;
const ROW = /<li\b[^>]*>\s*<h3>\s*(\d{4}-\d{2}-\d{2})\s*<span\b[^>]*>\s*((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)\s*<\/span>[\s\S]{0,200}?<\/h3>\s*<dl\b[^>]*>\s*<dt\b[^>]*>([\s\S]{0,2000}?)<\/dt>/gi;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
// "包裹尺寸：30.10*28.50*3.70cm": the parcel's three sides.
const SIZE = /包裹尺寸\s*[:：]\s*(\d{1,4}(?:\.\d{1,2})?)\s*[*×xX]\s*(\d{1,4}(?:\.\d{1,2})?)\s*[*×xX]\s*(\d{1,4}(?:\.\d{1,2})?)\s*cm/iu;
// A clause that names or reaches a person: a courier or signatory, a phone.
const CONTACT = /快递员|派件员|派送员|配送员|业务员|司机|签收人|代收人|收件人|收货人|电话|手机|(?<!\d)\d{7,}|\d{3}\*{2,}\d{2,}/u;
const PLACE = /【([^【】]{1,60})】/u;
// The scans its sentences are built around, the more telling first.
const SCANS = /清关完毕|发往下一站|快件到达|单号已打印/u;

/** A Canada Air Express number, without spaces or hyphens. */
export function normalizeCanadaAirNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

/** A row's sentence without a store's customer nickname or the clauses that name a person or a phone. */
export function canadaAirWording(value: string): string {
  // A store is named 【store-nickname】; the nickname is the customer's.
  const named = value.replace(/【([^【】\-－]{0,60})[-－][^【】]{0,60}】/gu, '【$1】');
  const kept: string[] = [];
  // A comma inside a bracketed place ends no clause.
  for (const clause of named.split(/(?<=[，,；;。！!])(?![^【】]*】)/u)) {
    const words = clause.trim();
    if (words && !CONTACT.test(words)) kept.push(words);
  }
  return clean(kept.join(''), 300).replace(/^[\s,，;；:：。]+|[\s,，;；:：]+$/gu, '').replace(/\s*【/gu, '【');
}

/** The waybill's rows, newest first. */
export function parseCanadaAirPage(html: string, raw: string): CarrierResult {
  const number = normalizeCanadaAirNumber(raw);
  const chinese = CHINESE.exec(html)?.[1];
  if (chinese === undefined) {
    if (NOT_FOUND.test(html)) throw new NotFoundError(PROVIDER);
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without rows or its not-found alert`);
  }
  // The page heads the rows with the delivery waybill and lists the numbers the parcel goes by.
  const names = [HEAD.exec(chinese)?.[1], ...[...html.matchAll(CODES)].map((match) => match[1])]
    .filter((value): value is string => typeof value === 'string').map((value) => normalizeTrackingNumber(textFromHtml(value, 80)));
  if (!names.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);

  const rows = [...chinese.matchAll(ROW)];
  if (!rows.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned a waybill without rows`);
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many rows`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const sentences = new Map<CarrierEvent, string>();
  for (const [, day, clock, sentence] of rows) {
    const parts = DATE.exec(day!);
    const date = parts && calendarDay(+parts[1]!, +parts[2]!, +parts[3]!);
    if (!date) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const description = canadaAirWording(textFromHtml(sentence!, 2000));
    if (!description) continue;
    const code = SCANS.exec(description.replace(/【[^】]*】/gu, ''))?.[0];
    const staged = canadaAirStage(code, description);
    const location = PLACE.exec(description)?.[1]?.trim();
    const event: CarrierEvent = { local_time: `${date}T${clock}`, description,
      ...(code ? { provider_code: code } : {}), ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    const key = JSON.stringify(event);
    if (seen.has(key)) continue;
    seen.add(key);
    sentences.set(event, textFromHtml(sentence!, 2000));
    events.push(event);
  }
  if (!events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned rows without wording`);

  // The rows come oldest first; rows on one clock keep their order.
  const position = new Map(events.map((event, index) => [event, index]));
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!) || position.get(b)! - position.get(a)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const sides = SIZE.exec(html)?.slice(1).map(Number) ?? [];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(sides.length && sides.every((side) => side > 0) ? { dimensions_text: `${sides.join(' × ')} cm` } : {}),
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    events,
  };
}
