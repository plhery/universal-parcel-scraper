import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { shengfengStage, statusMap } from './status.js';

export const PROVIDER = 'Shengfeng Logistics';
export const CARRIER = 'shengfeng-logistics';
const ORIGIN = 'https://w3o-csp.sfwl.net';
/** The order search www.sfwl.com.cn frames; its script asks the lookup below. */
export const SHENGFENG_PAGE = `${ORIGIN}/Search`;
/** The search page's request: a cache-busting random value, the waybill encoded twice and no phone. */
export const shengfengLookupUrl = (number: string, random = Math.random()): string =>
  `${ORIGIN}/Search/GetTrackInfo?r=${random}&sn=${encodeURIComponent(encodeURIComponent(number))}&phone=`;
// A waybill's reply is a few kilobytes.
export const SHENGFENG_MAX_BYTES = 256 * 1024;
/** The tracker's answer for a waybill it does not hold: it searches the last six months only. */
const NOT_FOUND = '仅支持近6个月的运单查询。';
const UNSET = '0001-01-01 00:00:00';
const MAX_ROWS = 500;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|nc_1_n1z|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// Mobile, landline and 400 numbers, whole.
const PHONE = /(?<!\d)(?:(?:\+?86[-\s]?)?1[3-9]\d{9}|0\d{2,3}-?\d{7,8}|400-?\d{3}-?\d{4})(?!\d)/g;

/** A waybill as the search takes it. The page asks for more than three characters; the public samples are eight digits. */
export function normalizeShengfengNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/g, '').toUpperCase() : '';
  if (!/^(?=[A-Z]*\d)[A-Z0-9]{4,30}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Shengfeng waybills are 4 to 30 letters and digits');
  return number;
}

/** The lookup's JSON, which the server labels text/html, or the failure a page in its place stands for. */
export function shengfengJson(body: string): unknown {
  const text = body.replace(/^\uFEFF/, '');
  try {
    return JSON.parse(text);
  } catch {
    if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Shengfeng answered with a browser check');
    if (/^\s*</.test(text)) throw new TransportError(PROVIDER, 'Shengfeng answered with a page instead of the lookup');
    throw new SchemaError(PROVIDER, 'Shengfeng returned an invalid reply');
  }
}

function text(record: JsonObject, key: string, max = 300): string {
  const value = record[key];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max * 4) throw new SchemaError(PROVIDER, 'Shengfeng returned an invalid trace field');
  return clean(value, max);
}

/** A trace's text without the signer or the inquiry phone. The sites, origin and next station stay. */
export function shengfengWording(remarks: string): string {
  return remarks
    .replace(/[，,]?\s*签收人[:：]?\s*(?:【[^】]{0,40}】|[^，,。；;【]{1,20})/g, '')
    .replace(/[，,]?\s*(?:查询|联系|服务)?电话[:：]?\s*(?:【[^】]{0,40}】|[\d\s()（）+-]*)/g, '')
    .replace(PHONE, '')
    .replace(/[（(]\s*[）)]|【\s*】/g, '')
    .replace(/[，,。；;\s]+$/, '')
    .trim();
}

/** A wall clock as the tracker writes it, `yyyy-MM-dd HH:mm:ss` in China's time. */
function clock(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)$/.exec(value);
  const day = match && calendarDay(+match[1]!, +match[2]!, +match[3]!);
  if (!match || !day) throw new SchemaError(PROVIDER, 'Shengfeng returned an invalid trace clock');
  return `${day}T${match[4]}`;
}

const sheet = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() : '');

/**
 * One trace as the page's progress view reads it, or nothing for the rows it hides (下线跟踪 and GPS)
 * and those without a clock. The staff who traced it (`opContacts`) is never read.
 */
function trace(item: unknown, number: string): CarrierEvent | undefined {
  if (!isRecord(item)) throw new SchemaError(PROVIDER, 'Shengfeng returned an invalid trace');
  if (item.sheetNo !== undefined && item.sheetNo !== null && sheet(item.sheetNo) !== number) {
    throw new IndeterminateError(PROVIDER, 'Shengfeng answered for another waybill');
  }
  const status = text(item, 'status', 40);
  if (status === '下线跟踪' || status.toUpperCase() === 'GPS') return undefined;
  const when = text(item, 'opBizDate', 40);
  if (!when || when === UNSET) return undefined;
  const description = shengfengWording(text(item, 'opRemarks', 400)) || status;
  if (!description) return undefined;
  const location = text(item, 'opCity', 60);
  const stage = status ? shengfengStage(status) : undefined;
  return { local_time: clock(when), description, ...(status ? { provider_code: status } : {}), ...(location ? { location } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
}

/**
 * The reply of `GET /Search/GetTrackInfo`: `state` true with `data`, a JSON string of the waybills
 * under the number with their traces, or `state` false with a notice. Only the waybill that is the
 * whole number asked is read, with its destination town and, once delivered, its signer (`signName`).
 * The recipient's mobile (`odr_reveiveMobile`), the customer's reference and the goods are never read.
 */
export function parseShengfeng(payload: unknown, raw: string): CarrierResult {
  const number = normalizeShengfengNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Shengfeng returned an invalid reply');
  const { state, msg, data } = payload;
  if (state === false) {
    if (data === null && typeof msg === 'string' && msg.trim() === NOT_FOUND) {
      throw new NotFoundError(PROVIDER, 'Shengfeng holds no waybill under this number in the last six months');
    }
    throw new IndeterminateError(PROVIDER, 'Shengfeng did not complete the lookup');
  }
  if (state !== true || typeof data !== 'string' || data.length > SHENGFENG_MAX_BYTES) throw new SchemaError(PROVIDER, 'Shengfeng returned an invalid reply');
  let waybills: unknown;
  try {
    waybills = JSON.parse(data);
  } catch {
    throw new SchemaError(PROVIDER, 'Shengfeng returned waybills that are not JSON');
  }
  if (!Array.isArray(waybills) || !waybills.every(isRecord)) throw new SchemaError(PROVIDER, 'Shengfeng returned an invalid waybill list');
  // An empty list, unlike the six-month notice, does not say whether the tracker holds the waybill.
  if (!waybills.length) throw new NoHistoryError(PROVIDER, 'Shengfeng answered the waybill with an empty list');
  const matching = waybills.filter(waybill => sheet(waybill.sheetNo) === number);
  if (!matching.length) throw new IndeterminateError(PROVIDER, 'Shengfeng answered for another waybill');
  if (matching.length > 1) throw new IndeterminateError(PROVIDER, 'Shengfeng holds several waybills under this number');
  const { traces } = matching[0]!;
  if (!Array.isArray(traces) || traces.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Shengfeng returned an invalid trace list');
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const item of traces) {
    const event = trace(item, number);
    const key = JSON.stringify(event);
    if (!event || seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, 'Shengfeng lists the waybill without a trace', { reason: 'listed' });
  // The tracker lists traces oldest first; same-minute traces keep that order, reversed.
  events.reverse().sort((left, right) => right.local_time!.localeCompare(left.local_time!));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? text(matching[0]!, 'signName', 80) : '';
  const town = text(matching[0]!, 'dstCity', 80);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    ...(signer ? { signed_by: signer } : {}),
    ...(town ? { receiver_address: town } : {}),
    events,
  };
}
