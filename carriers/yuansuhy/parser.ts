import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, yuansuStage } from './status.js';

export const PROVIDER = 'Yuansu Freight';
export const CARRIER = 'yuansuhy';
// An order's reply is under 1 kB.
export const YUANSU_MAX_BYTES = 64 * 1024;
/** The clock of the firm's transfer centres, all in China. */
export const YUANSU_ZONE = 'Asia/Shanghai';
// Ten digits on the public sample; the page's form sends any order number.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
// The tracker's answer for an order it does not know: "the order does not exist".
const NOT_FOUND = '订单不存在';
// "2024-01-25 15:26:28": a wall clock without a zone.
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// The page has six slots; a longer list is a changed reply.
const MAX_ROWS = 40;
// The centre a row was scanned at: "到达【福州转运中心】", or the first of "已由【上海转运中心】发往【福州转运中心】".
const PLACE = /^(?:到达|已由)【([^【】]{1,40})】/u;
// A line that names or reaches a person, which no public row has shown.
const CONTACT = /派送员|派件员|快递员|收件人|签收人|电话|手机|1[3-9]\d{9}|\d{3,4}-\d{7,8}/u;

/** An order on Yuansu's tracker, without spaces or hyphens. */
export function normalizeYuansuNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Yuansu Freight orders are 6 to 30 letters and digits');
  return number;
}

/** A reply that is not the tracker's JSON: a browser check, or a changed route. */
export function notJson(body: string): never {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
}

/**
 * The rows of a reply. `{"msg":"订单不存在","code":-1}` is the tracker's answer for an order it does not know; any
 * other refusal is inconclusive.
 */
function readReply(payload: unknown): unknown[] {
  if (!isRecord(payload) || (typeof payload.code !== 'number' && typeof payload.code !== 'string')) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  if (String(payload.code) !== '1') {
    if (String(payload.code) === '-1' && payload.msg === NOT_FOUND) throw new NotFoundError(PROVIDER, `${PROVIDER} has no order under this number`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  if (!Array.isArray(payload.msg) || payload.msg.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  return payload.msg as unknown[];
}

/** A row's slot, its text and its clock: `{"2":"已由【…】发往【…】","2_time":"2024-01-25 19:09:23"}`. */
function slotOf(entry: unknown): { slot: number; text: string; time: string } {
  if (!isRecord(entry)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
  const slots = Object.keys(entry).filter((key) => /^\d{1,2}$/u.test(key));
  const slot = slots[0];
  const text = slot === undefined ? undefined : entry[slot];
  const time = slot === undefined ? undefined : entry[`${slot}_time`];
  if (slots.length !== 1 || typeof text !== 'string' || text.length > 4000 || typeof time !== 'string') {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
  }
  return { slot: Number(slot), text, time };
}

interface Read {
  readonly local: string;
  readonly slot: number;
  readonly event: CarrierEvent & { local_time: string };
}

/**
 * Yuansu's history for one order, newest first: the reply of `order/queryMsg`, `{code, msg}`, whose rows fill the
 * page's numbered slots oldest first, each a text naming the transfer centres in brackets and a wall clock without
 * a zone. The centres are in China, so each row keeps its wall clock and gains the instant it is in Shanghai. The
 * reply does not repeat the number; the tracker answers the whole number only, not a part of it or a longer one.
 */
export function parseYuansu(payload: unknown, raw: string, readAt = Date.now()): CarrierResult {
  normalizeYuansuNumber(raw);
  const rows = readReply(payload);
  const seen = new Set<string>();
  const read: Read[] = [];
  for (const entry of rows) {
    const { slot, text, time } = slotOf(entry);
    const clock = CLOCK.exec(time.trim());
    const local = clock ? `${clock[1]}T${clock[2]}` : '';
    // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
    const checked = local ? isoTime(local, 'UTC') : null;
    if (!checked || checked.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const description = clean(text.replace(/<[^>]*>/gu, ' '), 300);
    if (!description || CONTACT.test(description)) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const place = PLACE.exec(description)?.[1]?.trim();
    const staged = yuansuStage(description);
    const instant = isoTime(local, YUANSU_ZONE);
    read.push({ local, slot, event: {
      ...(instant && instant.timestamp <= readAt + CLOCK_SKEW_MS ? { time: instant.iso, time_zone: YUANSU_ZONE, time_zone_basis: 'carrier' as const } : {}),
      local_time: local, ...(place ? { location: place } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  if (!read.length) throw new NoHistoryError(PROVIDER);
  // The slots run oldest first; equal clocks keep the later slot first.
  const events = read.sort((left, right) => right.local.localeCompare(left.local) || right.slot - left.slot).map((entry) => entry.event);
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
    events,
  };
}
