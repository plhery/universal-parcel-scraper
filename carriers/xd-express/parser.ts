/**
 * XD Express's waybill query, `Express.aspx` on www.xdexpress.com.au, is an ASP.NET page: a lookup posts
 * the page's view state back with the numbers in `txtNo`. Each number gets a block that heads its rows
 * with the waybill, the Chinese courier's number it was handed to, its origin and its destination city.
 * Its rows come oldest first, a wall clock to the minute and a sentence: XD's own up to customs
 * clearance in China, then the Chinese courier's, quoted with the courier's names, phones and a parcel
 * point's address. A number it does not know gets an empty block reading 没有跟踪信息.
 *
 * The reader keeps each row's clock and sentence, less the asides in brackets, which hold hotlines,
 * phones and addresses, the courier's names and any clause that names a person or a phone, or begins
 * with advice. The courier, the signer and the parcel point go into their fields from the whole sentence.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { statusMap, xdStage } from './status.js';

export const PROVIDER = 'XD Express';
export const XD_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// XD, eight digits and AU on its waybills; the page takes any code.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const NOT_FOUND = '没有跟踪信息';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const BLOCK = /<div\b[^>]*class="yes-express"[^>]*>([\s\S]*?)(?=<div\b[^>]*class="yes-express"|$)/gi;
const ECHO = /<div\b[^>]*class="express-id"[^>]*>([^<]{0,80})<\/div>/i;
const ROW = /<dd\b[^>]*class="express-list-time"[^>]*>([^<]{0,40})<\/dd>\s*<dd\b[^>]*>([\s\S]{0,4000}?)<\/dd>/gi;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d))?$/;
// A clause that names or reaches a person, or a phone.
const CONTACT = /电话|电联|手机|热线|投诉|快递员|业务员|派件员|派送员|配送员|司机[:：]|签收人|代收人|收件人[:：]|(?<!\d)\d{5,}|\d{3}\*{2,}\d{2,}/u;
// A row of the Chinese courier's begins with its city, a parcel point's with 代收点.
const PLACE = /^【([^【】]{1,30})】/u;
// The scans its sentences are built around, the more telling first.
const SCANS = /已签收|已投递|已暂存|正在为您派送|已离开|已到达|已揽收|清关完毕|清关中|已抵达中国|航班已飞往|海关进行安检|等待分拣|身份证信息|司机收件成功|运单已创建/u;

const PARTNER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;
const COUNTRY = /\s([A-Z]{2})$/;
const DESTINATION = /^(?:[^-－]*[-－]\s*(\S.*?))?\s+([A-Z]{2})$/u;

/** An XD Express waybill, without spaces or hyphens. */
export function normalizeXdNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 6 to 30 letters and digits`);
  return number;
}

/**
 * A row's sentence without its bracketed asides, the courier's names, and the clauses that name a
 * person or a phone or begin with advice.
 */
export function xdWording(value: string): string {
  let text = value;
  // Innermost first, as a parcel point's hotline sits inside its address.
  for (let pass = 0; pass < 4; pass += 1) text = text.replace(/[(（][^()（）]{0,300}[)）]/gu, '');
  text = text.replace(/\[[^\]]{0,80}\]/gu, '').replace(/【[^【】]{0,120}\d{5,}[^【】]{0,120}】/gu, '');
  // A branch named with its courier, `公司-name`, and a courier's name after the word.
  text = text.replace(/(公司|分部|网点|站点|门店|部)[-－][一-龥·]{1,5}(?=[\s,，;；。]|$)/gu, '$1')
    .replace(/(?:快递员|业务员|派件员|派送员|配送员)[:：]?\s*[一-龥·]{1,5}(?=[\s,，;；。]|$)/gu, '');
  const kept: string[] = [];
  for (const clause of text.split(/(?<=[，,；;。！!])(?![^【】]*】)/u)) {
    const words = clause.trim();
    if (!words || /^[,，;；。]+$/u.test(words) || words.startsWith('如') || CONTACT.test(words)) continue;
    kept.push(words);
  }
  return clean(kept.join(''), 300).replace(/^[\s,，;；:：。]+|[\s,，;；:：。]+$/gu, '');
}

/** A value of the block's heading, "转运单号：" and the cell after it. */
function heading(block: string, label: string): string {
  return textFromHtml(new RegExp(`<td\\b[^>]*>\\s*${label}[:：]\\s*</td>\\s*<td\\b[^>]*>([^<]{0,120})</td>`, 'u').exec(block)?.[1] ?? '', 120);
}

/** The waybill's rows, newest first. */
export function parseXdPage(html: string, raw: string): CarrierResult {
  const number = normalizeXdNumber(raw);
  const blocks = [...html.matchAll(BLOCK)].map((match) => match[1]!);
  if (!blocks.length) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without an answer`);
  }
  const echoed = (block: string) => normalizeTrackingNumber(textFromHtml(ECHO.exec(block)?.[1] ?? '', 80));
  const block = blocks.find((candidate) => echoed(candidate) === number);
  if (!block) {
    // It answers a number it does not know with one empty block.
    if (blocks.length === 1 && !echoed(blocks[0]!) && blocks[0]!.includes(NOT_FOUND) && !blocks[0]!.includes('express-list-time')) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another waybill`);
  }

  const rows = [...block.matchAll(ROW)];
  if (!rows.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned a waybill without rows`);
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many rows`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const sentences = new Map<CarrierEvent, string>();
  for (const [, stamp, sentence] of rows) {
    const clock = CLOCK.exec(textFromHtml(stamp!, 40));
    const date = clock && calendarDay(+clock[1]!, +clock[2]!, +clock[3]!);
    if (!clock || !date) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const whole = textFromHtml(sentence!, 4000);
    const description = xdWording(whole);
    if (!description) continue;
    const code = SCANS.exec(description.replace(/【[^】]*】/gu, ''))?.[0];
    const staged = xdStage(code, description);
    const place = PLACE.exec(description)?.[1]?.trim();
    const location = place && place !== '代收点' ? place : undefined;
    const event: CarrierEvent = { local_time: `${date}T${clock[4]}:${clock[5] ?? '00'}`, description,
      ...(code ? { provider_code: code } : {}), ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    const key = JSON.stringify(event);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
    sentences.set(event, whole);
  }
  if (!events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned rows without wording`);

  // The rows come oldest first; rows on one clock keep their order.
  const position = new Map(events.map((event, index) => [event, index]));
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!) || position.get(b)! - position.get(a)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  // "7790085758048", "澳大利亚 AU" and "中国-上饶市 CN": the Chinese courier's number, the origin and the destination city.
  const partner = normalizeTrackingNumber(heading(block, '转运单号'));
  const origin = COUNTRY.exec(heading(block, '始发地'))?.[1];
  const [, city, destination] = DESTINATION.exec(heading(block, '目的地')) ?? [];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(PARTNER.test(partner) && partner !== number ? { delivery_tracking_number: partner } : {}),
    ...(origin ? { origin_country: origin } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(city ? { receiver_address: city } : {}),
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    events,
  };
}
