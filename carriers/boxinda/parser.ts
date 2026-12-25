import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields, sinceLastMove, type NamedCourier } from '../../core/result/courier.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/text.js';
import { boxindaStage, statusMap } from './status.js';

export const PROVIDER = 'Boxinda Logistics';
export const CARRIER = 'boxinda';
// The tracking page is about 6 kB.
export const BOXINDA_MAX_BYTES = 256 * 1024;
/** The clock of the firm's Beijing warehouse and vans. */
export const BOXINDA_ZONE = 'Asia/Shanghai';
// A and fourteen digits on the public sample; the form takes any order number.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const MAX_ROWS = 300;
// The page's answer for an order it does not know: "no logistics information".
const NOT_FOUND = '无物流信息';
// The search box, which the page fills with the number it answers for.
const ECHO = /<input\b[^>]*\bname="ano"[^>]*\bvalue="([^"]{0,64})"/u;
const LIST = /<ul class="tms_progress"[^>]*>([\s\S]{0,200000}?)<\/ul>/u;
const ITEM = /<li\b[^>]*>([\s\S]*?)<\/li>/gu;
// "【上车扫描】2025-02-18 19:37:39 送货人：…": the label, a wall clock without a zone, and the text.
const ROW = /^【([^【】]{1,20})】\s*(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})\s*(.*)$/u;
// A label after which a row names the recipient's address, the driver and the driver's mobile, or the code the
// recipient signs with. The text from there on is left out.
const PERSONAL = /(?:配送地址|收货地址|送货地址|地址|送货人|配送员|派送员|快递员|司机|收货人|收件人|签收人|签收确认码|确认码|联系电话|电话|手机)\s*[:：]/u;
// "配送地址：<district> <partly masked address>" on the first row, "送货人：<branch>--<firm> <driver> <mobile>" on the loading row.
const ADDRESS = /(?:配送地址|收货地址|送货地址)\s*[:：]\s*([^\s:：][^:：]{1,200}?)[\s*-]*$/u;
const DRIVER = /送货人\s*[:：]\s*(?:\S+\s+)*?(\p{Script=Han}{2,8})\s+(1[3-9]\d{9})\s*$/u;
const PHONE = /(?<!\d)(?:1[3-9]\d{9}|0\d{2,3}-?\d{7,8})(?!\d)/u;

/** An order on Boxinda's tracker, without spaces or hyphens. */
export function normalizeBoxindaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Boxinda orders are 6 to 30 letters and digits');
  return number;
}

/** A row's text without the address, driver, mobile or signing code it names. */
export function boxindaText(text: string): string {
  const personal = PERSONAL.exec(text);
  const kept = (personal ? text.slice(0, personal.index) : text).replace(/[\s，,；;:：]+$/u, '').trim();
  return PHONE.test(kept) ? '' : kept;
}

interface Read {
  readonly local: string;
  readonly tie: number;
  readonly event: CarrierEvent & { local_time: string };
}

/**
 * Boxinda's history for one order, newest first: the tracking page's list, whose rows run oldest first, each a
 * label in brackets, a wall clock without a zone and a text. The firm delivers within Beijing, so each row keeps
 * its wall clock and gains the instant it is in Shanghai's zone. The page fills its search box with the number it
 * answers for and says `无物流信息` for an order it does not know; it answers the whole number only, not a part
 * of it. The address and the driver a row names are fields of the result; the
 * signing code is masked and left out.
 */
export function parseBoxinda(html: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeBoxindaNumber(raw);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const echo = ECHO.exec(html)?.[1];
  const list = LIST.exec(html)?.[1];
  if (echo === undefined || list === undefined) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tracking list`);
  // The page answers for the number in its box; another number there is not this order's answer.
  if (normalizeTrackingNumber(echo) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const items = [...list.matchAll(ITEM)].map((item) => textFromHtml(item[1], 1000));
  if (items.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  if (items.length === 1 && items[0] === NOT_FOUND) throw new NotFoundError(PROVIDER, `${PROVIDER} has no order under this number`);
  const seen = new Set<string>();
  const read: Read[] = [];
  let address: string | undefined;
  const drivers = new Map<CarrierEvent, NamedCourier>();
  for (const [index, item] of items.entries()) {
    const row = ROW.exec(item);
    if (!row) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const [, label, day, clock, text] = row as unknown as [string, string, string, string, string];
    const local = `${day}T${clock}`;
    // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
    const checked = isoTime(local, 'UTC');
    if (!checked || checked.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    address = ADDRESS.exec(text)?.[1] ?? address;
    const kept = boxindaText(text);
    const description = `【${label.trim()}】${kept}`.slice(0, 300);
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = boxindaStage(label.trim(), description);
    const instant = isoTime(local, BOXINDA_ZONE);
    const event = {
      ...(instant && instant.timestamp <= readAt + CLOCK_SKEW_MS ? { time: instant.iso, time_zone: BOXINDA_ZONE, time_zone_basis: 'carrier' as const } : {}),
      local_time: local, description, provider_code: label.trim(),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    read.push({ local, tie: index, event });
    const driver = DRIVER.exec(text);
    if (driver) drivers.set(event, { name: driver[1]!, phone: driver[2]! });
  }
  if (!read.length) throw new NoHistoryError(PROVIDER);
  // The rows run oldest first; equal clocks keep the later row first.
  const events = read.sort((left, right) => right.local.localeCompare(left.local) || right.tie - left.tie).map((entry) => entry.event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time,
    expected_delivery: null,
    ...(address ? { receiver_address: address } : {}),
    ...courierFields(sinceLastMove(events).map((event) => drivers.get(event))),
    events,
  };
}
