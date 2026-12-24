import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/index.js';
import { qalwlStage, statusMap } from './status.js';

export const PROVIDER = "Qi'anli Logistics";
export const CARRIER = 'qalwl';
// The query page is fourteen kilobytes with a short history, most of it the template.
export const QALWL_MAX_BYTES = 512 * 1024;
/** The firm runs road freight out of Suzhou, on China's clock. */
export const QALWL_ZONE = 'Asia/Shanghai';

// Letters and digits with a digit: QAL and twelve digits on the sample.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,30}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// The query form, which the page always keeps.
const FORM = /<div class="box_cx">\s*<form\b[^>]*>[\s\S]{0,1000}?<input\b[^>]*\bname="order_num"[\s\S]{0,1000}?<\/form>/u;
// The history list and its rows: a bold label and a clock, then the row's text.
const LIST = /<ul class="ul_re">([\s\S]*?)<\/ul>/gu;
const ROW = /<li>\s*<span>\s*<b\b[^>]*>([^<]{0,40})<\/b>\s*([^<]{0,40})<\/span>\s*<p>([\s\S]{0,2000}?)<\/p>\s*<\/li>/gu;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// Brackets holding nothing, or digits only, which the system leaves where a field is empty or a phone number.
const EMPTY_BRACKETS = /【[\d\s+-]*】/gu;
// A signer and a truck plate, each with the separator before it.
const SIGNER = /[\s,，;；]*签收人(?:是|为)?[:：]?\s*[^，,。;；\s【】]{1,20}/gu;
const PLATE = /[\s,，;；]*(?:车牌号?[:：]?\s*)?[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-HJ-NP-Z][·•]?[A-HJ-NP-Z0-9]{4,5}[A-HJ-NP-Z0-9挂学警港澳](?![A-Z0-9])/gu;
const PHONE = /(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)0\d{2,3}-?\d{7,8}(?!\d)|(?<!\d)400-?\d{3}-?\d{4}(?!\d)/u;
// The label a phone number follows, which goes with it.
const PHONE_LABEL = /[\s,，;；]*(?:联系|查询|咨询)?(?:电话|手机|方式)[:：]?\s*$/u;
// The branch a row names: 快递已到达郑州市网点, 快递已从苏州市网点发出.
const BRANCH = /已(?:到达|从)([^，,。;；\s【】]{2,20}?)网点/u;
const MAX_ROWS = 300;

/** A Qi'anli waybill number, without spaces or hyphens. */
export function normalizeQalwlNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, "Qi'anli Logistics waybill numbers are 5 to 30 letters and digits");
  return number;
}

/** A blocked or changed query page: a bot check is a challenge, anything else a changed page. */
function unreadable(body: string, message: string): never {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  throw new SchemaError(PROVIDER, message);
}

/** A row's wall clock to the second; a time the calendar has not is a changed page. */
function wallClock(value: string): string {
  const match = CLOCK.exec(textFromHtml(value, 40));
  const local = match ? `${match[1]}T${match[2]}` : '';
  // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
  const parsed = local ? isoTime(local, 'UTC') : null;
  if (!parsed || parsed.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  return local;
}

/** A row's text without empty or digit-only brackets, a signer, a plate, or anything after a phone number. */
export function qalwlWording(value: string): string {
  const text = textFromHtml(value, 2000).replace(EMPTY_BRACKETS, '').replace(SIGNER, '').replace(PLATE, '');
  const phone = PHONE.exec(text);
  return clean(phone ? text.slice(0, phone.index).replace(PHONE_LABEL, '') : text, 300).replace(/[\s,，;；:：。]+$/u, '');
}

/**
 * The query page's answer to `GET /info-7-c.html?order_num=…`. A list (`ul_re`) gives the
 * history newest first, each row a bold label, a clock and a sentence. The page does not repeat
 * the number. For a number it holds nothing under, the page stops right after its form, with no
 * notice; a list without a row says no more. Both are inconclusive. Anything else is a changed or
 * blocked page.
 */
export function parseQalwl(body: string, raw: string, readAt = Date.now()): CarrierResult {
  normalizeQalwlNumber(raw);
  const form = FORM.exec(body);
  if (!form) unreadable(body, `${PROVIDER} returned a page without its query form`);
  const lists = [...body.matchAll(LIST)];
  if (lists.length === 0) {
    // The page cut short after the form is its answer for an unknown number.
    if (!body.slice(form.index + form[0].length).trim()) {
      throw new IndeterminateError(PROVIDER, `${PROVIDER} shows no waybill under this number`, { reason: 'portal_not_found' });
    }
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without a history`);
  }
  const list = lists[0]![1]!;
  const rows = [...list.matchAll(ROW)];
  if (lists.length !== 1 || rows.length > MAX_ROWS || rows.length !== (list.match(/<li\b/gu)?.length ?? 0)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  }
  if (rows.length === 0) throw new IndeterminateError(PROVIDER, `${PROVIDER} shows no history under this number`, { reason: 'portal_not_found' });

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const sentences = new Map<CarrierEvent, string>();
  for (const [, label, clock, text] of rows) {
    const local = wallClock(clock!);
    const code = clean(textFromHtml(label!, 40), 40);
    const description = qalwlWording(text!) || code;
    if (!description) continue;
    const key = JSON.stringify([local, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const location = clean(BRANCH.exec(description)?.[1] ?? '', 80);
    const time = isoTime(local, QALWL_ZONE);
    const staged = qalwlStage(code, description);
    const event: CarrierEvent = {
      ...(time && time.timestamp <= readAt + CLOCK_SKEW_MS ? { time: time.iso, time_zone: QALWL_ZONE, time_zone_basis: 'carrier' } : {}),
      local_time: local, ...(location ? { location } : {}), description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    events.push(event);
    sentences.set(event, textFromHtml(text!, 2000));
  }
  // The list gives the newest first; rows at one clock keep its order.
  events.sort((left, right) => (left.local_time! < right.local_time! ? 1 : left.local_time! > right.local_time! ? -1 : 0));
  if (!events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    events,
  };
}
