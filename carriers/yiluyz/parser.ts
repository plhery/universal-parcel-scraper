import { load } from '../../core/transport/html.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { statusMap, yiluyzStage } from './status.js';

export const PROVIDER = 'Yilu Yunzhuan';
export const CARRIER = 'yiluyz';
/** The page the home page's box opens, which renders a waybill's rows on the server. */
export const YILUYZ_SELECT = 'https://www.16zcn.com/select/';
// A waybill's page is under ten kilobytes.
export const YILUYZ_MAX_BYTES = 256 * 1024;

// YLA, four digits and two letters on the public sample; the box takes any waybill.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,30}$/;
// "2026/5/8 6:33:52": the row's wall clock, without a zone, its month, day and hour unpadded.
const CLOCK = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/;
// "运单编号：YLA…  转运至：顺丰快递GO（SF…）": the waybill, then the courier in China and its waybill once handed over.
const HEADING = /^运单编号[:：]\s*([A-Za-z0-9 -]{1,64}?)(?:\s+转运至[:：]\s*(.{1,80}))?$/u;
const HANDOFF = /^([^（）()]{1,30}?)\s*[（(]\s*([A-Za-z0-9]{6,40})\s*[）)]$/u;
// Couriers in China the hand-over may name, as Chinese names them.
const COURIERS: readonly (readonly [RegExp, string])[] = [
  [/顺丰/u, 'sf-express'], [/中通/u, 'zto'], [/圆通/u, 'yto'], [/申通/u, 'sto'], [/韵达/u, 'yunda'], [/京东/u, 'jd-logistics'],
  [/邮政|EMS/iu, 'china-post'],
];
const NOT_FOUND = /^没有该运单的信息[!！]?$/u;
// The courtesy note the first row carries: the firm does not call recipients.
const TIP = /[（(]\s*温馨提示[^（）()]*[）)]/gu;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const MAX_ROWS = 300;

/** A waybill on the firm's tracker, without spaces or hyphens. */
export function normalizeYiluyzNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 5 to 30 letters and digits`);
  return number;
}

/** Whether a page is a browser check a CDN or a cloud firewall put in place of the tracker. */
export function isYiluyzChallenge(body: string): boolean {
  return CHALLENGE.test(body.slice(0, 64_000));
}

/** A row's wall clock to the second; a time the calendar has not is a changed page. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const day = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  const [hour, minute, second] = match ? [Number(match[4]), Number(match[5]), Number(match[6] ?? '0')] : [];
  if (!match || !day || hour! > 23 || minute! > 59 || second! > 59) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${day}T${pad(hour!)}:${pad(minute!)}:${pad(second!)}`;
}

interface Handoff {
  readonly carrier: string;
  readonly number: string;
}

/** The courier in China and its waybill, when the heading names one courier whose own rules offer the number. */
function handoffOf(text: string | undefined, number: string): Handoff | null {
  const match = text ? HANDOFF.exec(text) : null;
  if (!match) return null;
  const onward = normalizeTrackingNumber(match[2]!);
  const named = COURIERS.filter(([name]) => name.test(match[1]!)).map(([, carrier]) => carrier);
  if (named.length !== 1 || onward === number || !(detectCarrierMatch(onward).candidates as string[]).includes(named[0]!)) return null;
  return { carrier: named[0]!, number: onward };
}

/**
 * The firm's history for one waybill from the `select` page: a table headed `运单编号：<number>`, with the
 * courier in China and its waybill once the parcel is handed over, over rows of a wall clock and a wording,
 * oldest first. The page gives no zone. A table whose one cell says 没有该运单的信息！ is the tracker's answer
 * for a waybill it does not know; a page without the table, or a heading for another number, has changed.
 */
export function parseYiluyz(html: string, raw: string): CarrierResult {
  const number = normalizeYiluyzNumber(raw);
  if (isYiluyzChallenge(html)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const $ = load(html);
  const tables = $('table.yundanTable');
  if (tables.length !== 1) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its waybill table`);
  const rows = tables.first().find('tr').toArray().map((row) => $(row));
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
  if (rows.length === 1 && NOT_FOUND.test(clean(rows[0]!.text(), 100))) {
    throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
  }
  const heading = HEADING.exec(clean(rows[0]?.children('th').first().text() ?? '', 200));
  if (!heading) throw new SchemaError(PROVIDER, `${PROVIDER} returned a table without its waybill`);
  if (normalizeTrackingNumber(heading[1]!) !== number) throw new SchemaError(PROVIDER, `${PROVIDER} answered for another number`);
  const read: { index: number; event: CarrierEvent & { local_time: string } }[] = [];
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const cells = row.children('td');
    // The heading, the column titles, the hand-over line and a hidden notice are not rows.
    if (cells.length !== 2 || /display\s*:\s*none/i.test(row.attr('style') ?? '')) continue;
    const local = wallClock(clean(cells.eq(0).text(), 40));
    const description = clean(cells.eq(1).text().replace(TIP, ''), 300);
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = yiluyzStage(description);
    read.push({ index, event: { local_time: local, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) } });
  }
  if (!read.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the waybill without a row`, { reason: 'listed' });
  // Newest first; rows at one clock keep the page's order, which is oldest first.
  const events = read.sort((a, b) => b.event.local_time.localeCompare(a.event.local_time) || b.index - a.index).map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const handoff = handoffOf(heading[2], number);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time,
    expected_delivery: null,
    ...(handoff ? { delivery_carrier: handoff.carrier, delivery_tracking_number: handoff.number } : {}),
    events,
  };
}
