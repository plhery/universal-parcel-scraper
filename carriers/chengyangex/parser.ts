import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { chengyangexStage, statusMap } from './status.js';

export const PROVIDER = 'Chengyang Express';
export const CARRIER = 'chengyangex';
// A parcel's rows are a few kilobytes.
export const CHENGYANGEX_MAX_BYTES = 256 * 1024;

// IL and thirteen digits on the public sample; the page sends whatever is typed.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;
// "2023-04-07 09:32:37": the wall clock the system writes, without a zone.
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// The tracker's own words for a number it has no rows under.
const UNKNOWN = '未找到物流信息';
// "芝加哥操作中心": the operations centre that wrote a row, the one party of a row that names a place.
const STATION = /操作中心$/u;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// A clause that names a person or gives a phone: a courier, a signer, an agent, a hotline.
const CONTACT = /电话|手机|致电|联系|电联|热线|快递员|派件员|派送员|业务员|司机|签收人|代收人|收件人|收货人|(?<![A-Z\d])\d{7,}/iu;
const BRACKETED = /【[^【】]{0,200}】|[（(][^（）()]{0,200}[）)]/gu;
const CHINA = /飞往中国|中国境内/u;
const MAX_ROWS = 200;

/** A number for Chengyang Express's tracker, without spaces or hyphens. */
export function normalizeChengyangexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Chengyang Express numbers are 8 to 30 letters and digits');
  return number;
}

/** The reply's JSON; a bot check in its place is a challenge, anything else a changed reply. */
export function chengyangexJson(body: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { cause });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
}

/** A row's text without a bracket or clause that names a person or gives a phone. */
export function chengyangexText(value: string): string {
  const text = value.replace(BRACKETED, (whole) => (CONTACT.test(whole) ? '' : whole));
  const kept = text.split(/(?<=[，,；;。！!])/u).filter((clause) => !CONTACT.test(clause));
  return clean(kept.join(''), 300).replace(/^[\s,，;；:：。]+|[\s,，;；:：。]+$/gu, '');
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
 * The parcel's rows, newest first. Each keeps its wall clock alone: the reply states no zone, and rows
 * from the member portal, the Chicago operations centre and the firm's staff in China need not share
 * one. The sentence (`Reason`) is the description; the operations centre that wrote a row is its place.
 * A repeated row is read once.
 */
function rowsOf(rows: readonly unknown[]): CarrierEvent[] {
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
  const seen = new Set<string>();
  const read: { local: string; index: number; event: CarrierEvent }[] = [];
  for (const [index, row] of rows.entries()) {
    if (!isRecord(row) || typeof row.Reason !== 'string' || (row.EditNames != null && typeof row.EditNames !== 'string')) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    }
    const local = wallClock(row.Date);
    const description = chengyangexText(row.Reason.slice(0, 2000));
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const party = typeof row.EditNames === 'string' ? clean(row.EditNames, 60) : '';
    const location = STATION.test(party) && !CONTACT.test(party) ? party : '';
    const staged = chengyangexStage(description);
    read.push({ local, index, event: {
      local_time: local, ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  return read.sort((left, right) => (left.local < right.local ? 1 : left.local > right.local ? -1 : left.index - right.index))
    .map((row) => row.event);
}

/**
 * One parcel's history from `Home/QueryLogisticsInfor`, `{Result, Data, ErrorCode, ErrorInfor}`.
 * `Result` false with no data and `ErrorInfor` 未找到物流信息 is the tracker's answer for a number it has
 * no rows under; any other refusal is inconclusive. The reply does not repeat the number: the tracker
 * matches the whole number asked, in either case, and answers a shorter one as unknown.
 */
export function parseChengyangex(payload: unknown, raw: string): CarrierResult {
  normalizeChengyangexNumber(raw);
  if (!isRecord(payload) || typeof payload.Result !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!payload.Result) {
    if (payload.Data == null && typeof payload.ErrorInfor === 'string' && payload.ErrorInfor.trim() === UNKNOWN) {
      throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
    }
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  if (!Array.isArray(payload.Data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const events = rowsOf(payload.Data);
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without a row`, { reason: 'listed' });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(events.some((event) => CHINA.test(event.description ?? '')) ? { destination_country: 'CN' } : {}),
    events,
  };
}
