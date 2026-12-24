import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { hlyexCodeStage, statusMap } from './status.js';

export const PROVIDER = 'Haolaiyun';
export const CARRIER = 'hlyex';
// A waybill's reply is about seven hundred bytes a row.
export const HLYEX_MAX_BYTES = 512 * 1024;

// Haolaiyun's waybills are twelve digits starting with 1; the service takes letters and digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// A clause that names a person or gives a phone: a driver, a courier, a signer, a branch's phone, a hotline.
const CONTACT = /电话|手机|致电|联系|电联|热线|投诉|司机|快递员|业务员|派件员|派送员|送货员|揽收人|签收人|代收人|收件人|收货人|(?<![A-Z\d])\d{7,}/iu;
const BRACKETED = /【[^【】]{0,200}】|[（(][^（）()]{0,200}[）)]|\[[^[\]]{0,200}\]/gu;
const MAX_ROWS = 300;

/** A Haolaiyun waybill, without spaces or hyphens. */
export function normalizeHlyexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Haolaiyun waybills are 6 to 30 letters and digits');
  return number;
}

/** The reply's JSON; a bot check in its place is a challenge, anything else a changed reply. */
export function hlyexJson(body: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { cause });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
}

/**
 * A row's text without the people and phones it may name: a bracket that gives a contact goes,
 * then every clause that names a person or gives a phone. The waybill asked, which a row repeats,
 * is no phone.
 */
export function hlyexText(value: string, number: string): string {
  const contact = (text: string) => CONTACT.test(text.split(number).join(''));
  const text = clean(value.slice(0, 2000), 2000).replace(BRACKETED, (whole) => (contact(whole) ? '' : whole));
  // A comma inside a bracketed place ends no clause.
  const kept = text.split(/(?<=[，,；;。！!])(?![^[\]【】]*[\]】])/u).filter((clause) => !contact(clause));
  return clean(kept.join(''), 300).replace(/^[\s,，;；:：。]+|[\s,，;；:：。]+$/gu, '');
}

/** A row's wall clock to the second; a time the calendar has not is a changed reply. */
function wallClock(value: unknown): string {
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  const local = match ? `${match[1]}T${match[2]}` : '';
  // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
  const parsed = local ? isoTime(local, 'UTC') : null;
  if (!parsed || parsed.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  return local;
}

const text = (value: unknown, max: number): string => (typeof value === 'string' ? clean(value.slice(0, 400), max) : '');

/**
 * The waybill's rows, newest first as the service lists them. A row keeps its wall clock alone:
 * the reply states no zone. Its kind (`StateType`) is the row's code; the branch that wrote it
 * (`Area`, else `City`) is its place. The staff fields are never read. A repeated row is read once.
 * `sentences` gets each row's whole sentence, for the people it names.
 */
function rowsOf(rows: readonly Record<string, unknown>[], number: string, sentences: Map<CarrierEvent, string>): CarrierEvent[] {
  const seen = new Set<string>();
  const read: { local: string; index: number; event: CarrierEvent }[] = [];
  for (const [index, row] of rows.entries()) {
    if (typeof row.State !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const local = wallClock(row.Fdate);
    const description = hlyexText(row.State, number);
    if (!description) continue;
    const code = text(row.StateType, 40);
    const key = JSON.stringify([local, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const location = text(row.Area, 80) || text(row.City, 80);
    const coded = code ? hlyexCodeStage(code) : undefined;
    const worded = coded ? null : classifyWording(description, 'in_transit');
    const stage = coded ?? (worded!.source === 'none' ? undefined : worded!.stage);
    const event: CarrierEvent = {
      local_time: local, ...(location ? { location } : {}), description,
      ...(code ? { provider_code: code } : {}),
      ...(stage ? { stage, stage_source: coded ? 'carrier_map' : worded!.source } : {}),
    };
    sentences.set(event, row.State);
    read.push({ local, index, event });
  }
  return read.sort((left, right) => (left.local < right.local ? 1 : left.local > right.local ? -1 : left.index - right.index))
    .map((row) => row.event);
}

/**
 * One waybill's history from `api/Logistics/getByAwbno`, `{State, Errcode, Errmsg, data}`, the
 * reply the site's 货件跟踪 page reads. `State` true with an empty `data` is the service's answer
 * for a number it holds nothing under; `State` false is inconclusive. Each row of `data` names its
 * waybill in `Awbno`, which must be the number asked.
 */
export function parseHlyex(payload: unknown, raw: string): CarrierResult {
  const number = normalizeHlyexNumber(raw);
  if (!isRecord(payload) || typeof payload.State !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!payload.State) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(payload.data) || payload.data.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!payload.data.length) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
  const rows = payload.data as unknown[];
  if (!rows.every((row) => isRecord(row) && typeof row.Awbno === 'string' && normalizeTrackingNumber(row.Awbno) === number)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} did not answer for the waybill asked`);
  }
  const sentences = new Map<CarrierEvent, string>();
  const events = rowsOf(rows as Record<string, unknown>[], number, sentences);
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the waybill without a row`, { reason: 'listed' });
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  // The delivered row names its signer in a field of its own.
  const signer = stage === 'delivered' ? (rows as Record<string, unknown>[]).map((row) => text(row.SignName, 80)).find((name) => /\p{L}/u.test(name)) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}
