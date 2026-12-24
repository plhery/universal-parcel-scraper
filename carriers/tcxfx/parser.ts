import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import { courierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { statusMap, tcxfxStage } from './status.js';

export const PROVIDER = 'Zhengxin Xiaofeixia';
export const CARRIER = 'tcxfx';
/** The firm delivers in Zhengzhou, Luoyang and Shangqiu, all on China's one clock. */
export const TCXFX_ZONE = 'Asia/Shanghai';
// A parcel's rows are a few kilobytes.
export const TCXFX_MAX_BYTES = 256 * 1024;
// The verify code picture is a 60 by 20 PNG of a few hundred bytes, sent in base64.
const MAX_PICTURE_CHARS = 40_000;

// Twelve digits on the public sample; the page sends whatever is typed.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;
// "2026-11-13 14:27:16": the wall clock the system writes, without a zone.
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// A row's step, the digit beside its label (1 下单 … 5 签收).
const STEP = /^\d{1,2}$/;
const SUCCESS = '100000';
const REFUSED = '300000';
// The tracker's own words for a number it holds no waybill under, and for a verify code it does not accept.
const UNKNOWN = '运单不存在';
const WRONG_CODE = '无效验证码';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// A clause that names a person or gives a phone: the merchant's or staff member's who keyed a row, a courier, a signer.
const CONTACT = /电话|手机|致电|联系|电联|热线|操作人|快递员|派件员|派送员|业务员|司机|签收人|代收人|收件人|收货人|(?<![A-Z\d])\d{7,}/iu;
const BRACKETED = /【[^【】]{0,200}】|[（(][^（）()]{0,200}[）)]/gu;
// "快件已从<station>出发，发往<station>", "快件从<station>发往<station>": the station the parcel left.
const DEPARTED = /^快件(?:已)?从(.{1,30}?)(?:出发)?[，,]?发往/u;
// "快递员（<station> <name>，<phone>)": the delivering station, numbered as the firm numbers them, before the courier.
const COURIER_STATION = /快递员[（(](\d{1,3}[^\d\s（）()，,][^\s（）()，,]{0,28})\s/u;
// The courier after their station, "(6中原-西元一 <name>，<phone>)", or alone, "（<name> <phone>)".
const COURIER = /快递员[（(]\s*(?:\d{1,3}[^\d\s（）()，,][^\s（）()，,]{0,28}\s+)?([^\s\d（）()，,]{1,30})\s*[，,]?\s*(1[3-9]\d{9})?(?!\d)/u;
// "运单由商家导入，操作人（<shop>，<phone>)": the merchant who sent the parcel.
const MERCHANT = /由商家导入[，,]\s*操作人[（(]\s*([^（）()，,]{1,60}?)\s*[，,）)]/u;
const MAX_ROWS = 200;

/** A number for Zhengxin Xiaofeixia's tracker, without spaces or hyphens. */
export function normalizeTcxfxNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Zhengxin Xiaofeixia numbers are 8 to 30 letters and digits');
  return number;
}

/** A reply's JSON; a bot check in its place is a challenge, anything else a changed reply. */
export function tcxfxJson(body: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { cause });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
}

/** The verify code picture from the `cmd=100108` reply, `{code, data: {token}}` with the PNG in base64. */
export function tcxfxPicture(payload: unknown): Uint8Array {
  const token = isRecord(payload) && payload.code === SUCCESS && isRecord(payload.data) ? payload.data.token : undefined;
  if (typeof token !== 'string' || !token || token.length > MAX_PICTURE_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(token)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned no verify code picture`);
  }
  return Uint8Array.from(atob(token), (character) => character.charCodeAt(0));
}

/** Whether the search refused the verify code, the answer to a misread picture. */
export function tcxfxCodeRefused(payload: unknown): boolean {
  return isRecord(payload) && payload.code === REFUSED && typeof payload.message === 'string' && payload.message.trim() === WRONG_CODE;
}

/** A row's sentence without a bracket or clause that names a person or gives a phone. */
export function tcxfxText(value: string): string {
  const text = value.replace(BRACKETED, (whole) => (CONTACT.test(whole) ? '' : whole));
  const kept = text.split(/(?<=[，,；;。！!])/u).filter((clause) => !CONTACT.test(clause));
  return clean(kept.join(''), 300).replace(/^[\s,，;；:：。]+|[\s,，;；:：。]+$/gu, '');
}

/** The station a row names as its place: the one a move left, or the one the courier delivers from. */
function stationOf(value: string): string {
  const station = clean(DEPARTED.exec(value)?.[1] ?? COURIER_STATION.exec(value)?.[1] ?? '', 60);
  return station && !CONTACT.test(station) ? station : '';
}

/** A row's wall clock to the second; a time the calendar has not is a changed reply. */
function wallClock(value: unknown): string {
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  const local = match ? `${match[1]}T${match[2]}` : '';
  // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
  const parsed = local ? isoTime(local, 'UTC') : null;
  if (!parsed || parsed.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  return local;
}

/**
 * The parcel's rows, newest first. The reply lists them oldest first. Each is dated on China's clock
 * with `carrier` as the basis; a clock that would date a row after the read keeps its wall clock
 * alone. The sentence (`trackInfo`) without the names and phones it carries is the description, the
 * step digit (`status`) the code, and the station a row names its place. A repeated row is read once.
 * `sentences` gives each row's whole sentence.
 */
function rowsOf(rows: readonly unknown[], readAt: number): { events: CarrierEvent[]; sentences: Map<CarrierEvent, string> } {
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
  const seen = new Set<string>();
  const read: { local: string; index: number; event: CarrierEvent }[] = [];
  const sentences = new Map<CarrierEvent, string>();
  for (const [index, row] of rows.entries()) {
    if (!isRecord(row) || typeof row.trackInfo !== 'string' || typeof row.status !== 'string' || !STEP.test(row.status.trim())
      || (row.statusName != null && typeof row.statusName !== 'string')) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    }
    const local = wallClock(row.createTime);
    const code = row.status.trim();
    const sentence = row.trackInfo.slice(0, 2000);
    // A sentence that is all names and phones leaves the step's label.
    const description = tcxfxText(sentence) || clean(row.statusName ?? '', 30);
    if (!description) continue;
    const key = JSON.stringify([local, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const location = stationOf(sentence);
    const time = isoTime(local, TCXFX_ZONE);
    const staged = tcxfxStage(code, description);
    const event: CarrierEvent = {
      ...(time && time.timestamp <= readAt + CLOCK_SKEW_MS ? { time: time.iso, time_zone: TCXFX_ZONE, time_zone_basis: 'carrier' } : {}),
      local_time: local, ...(location ? { location } : {}), description, provider_code: code,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    sentences.set(event, sentence);
    read.push({ local, index, event });
  }
  const events = read.sort((left, right) => (left.local < right.local ? 1 : left.local > right.local ? -1 : right.index - left.index))
    .map((row) => row.event);
  return { events, sentences };
}

/** The shop that sent the parcel, the courier of the newest round with their phone, and who took a delivered parcel. */
function peopleOf(events: readonly CarrierEvent[], sentences: ReadonlyMap<CarrierEvent, string>, stage: Stage | undefined): Partial<CarrierResult> {
  const read = (pattern: RegExp) => events.map((event) => pattern.exec(sentences.get(event)!)).find(Boolean);
  const [courier, merchant] = [read(COURIER), read(MERCHANT)];
  return { ...relayedFields(events, stage, (event) => sentences.get(event)), ...(merchant ? { sender_name: merchant[1]! } : {}),
    ...courierFields([courier && { name: courier[1], phone: courier[2] }]) };
}

/**
 * One parcel's history from the `cmd=100201` search, `{code, data, message}` with the rows in `data`.
 * Code 300000 with 运单不存在 is the tracker's answer for a number it holds no waybill under, and so is a
 * success without data, which the tracking page shows as 没有查询到运单; any other refusal is
 * inconclusive. The reply does not repeat the number: the tracker matches the whole number asked and
 * answers one short of a digit as unknown.
 */
export function parseTcxfx(payload: unknown, raw: string, readAt = Date.now()): CarrierResult {
  normalizeTcxfxNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== SUCCESS) {
    if (payload.code === REFUSED && typeof payload.message === 'string' && payload.message.trim() === UNKNOWN) {
      throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
    }
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  if (payload.data == null) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
  if (!Array.isArray(payload.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const { events, sentences } = rowsOf(payload.data, readAt);
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the waybill without a row`, { reason: 'listed' });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...peopleOf(events, sentences, stage),
    events,
  };
}
