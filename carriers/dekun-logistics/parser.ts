import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { dekunStage, statusMap } from './status.js';

export const PROVIDER = 'Dekun Logistics';
export const CARRIER = 'dekun-logistics';
const ORIGIN = 'https://www.dekuncn.com';
/** The waybill page the site's search box opens; its script posts to the lookup below. */
export const dekunPage = (number: string): string => `${ORIGIN}/goodsnew-num_${number}.html`;
export const dekunLookupUrl = (number: string): string => `${ORIGIN}/goodsnew_detail_cx-num_${number}.html`;
// A waybill's reply is a few tens of kilobytes.
export const DEKUN_MAX_BYTES = 512 * 1024;
const ZONE = 'Asia/Shanghai';
const MAX_ROWS = 500;
const CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
// Alibaba's edge and the usual Chinese WAF pages, in place of the lookup's JSON.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|nc_1_n1z|waf\.tencent|Denied by|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// Mobile, landline and 400 numbers, whole.
const PHONE = /(?<!\d)(?:(?:\+?86[-\s]?)?1[3-9]\d{9}|0\d{2,3}-?\d{7,8}|400-?\d{3}-?\d{4})(?!\d)/g;
// Dekun's own rows after which the freight is on a truck: a short haul, the line haul, the last leg.
const DEPARTURES = new Set(['短驳出库', '分单配载', '终端中转']);

/** A Dekun waybill as the tracker takes it in its address: letters and digits. Kuaidi.com's are ten digits, alone or after DK. */
export function normalizeDekunNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Dekun waybills are 6 to 30 letters and digits');
  return number;
}

/** The lookup's JSON, which the server labels text/html, or the failure a page in its place stands for. */
export function dekunJson(body: string): unknown {
  const text = body.replace(/^\uFEFF/, '');
  try {
    return JSON.parse(text);
  } catch {
    if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Dekun answered with a browser check');
    if (/^\s*</.test(text)) throw new TransportError(PROVIDER, 'Dekun answered with a page instead of the lookup');
    throw new SchemaError(PROVIDER, 'Dekun returned an invalid reply');
  }
}

function text(record: JsonObject, key: string, max = 300): string {
  const value = record[key];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max * 4) throw new SchemaError(PROVIDER, 'Dekun returned an invalid row field');
  return clean(value, max);
}

/**
 * A row's text without the signer, the closing notice with the branch's phone, or any phone number.
 * Branch names, the next station and its expected arrival stay.
 */
export function dekunWording(info: string): string {
  return info
    .replace(/货物已由【[^】]{0,40}】签收/g, '货物已签收')
    .replace(/[，,]?\s*签收人[:：]?\s*【[^】]{0,40}】/g, '')
    .replace(/[。，,]?\s*如有疑问[\s\S]*$/, '')
    .replace(/[，,]?\s*(?:发站|到站|联系|查询)?电话[:：]\s*[\d\s()（）+-]*/g, '')
    .replace(PHONE, '')
    .replace(/[（(]\s*[）)]/g, '')
    .replace(/[，,。\s]+$/, '')
    .trim();
}

// A stock word for the recipient or a signature. 本人 stays: it says the recipient took the freight in person, as core/result/relayed.ts reads it.
const NO_NAME = /^(?:收件人|收货人|客户|已?签收|无)$/u;
// A city, county, district, prefecture or banner; another ending is a branch's, which is no recipient's town.
const TOWN = /^\p{Script=Han}{1,20}[市县区州盟旗]$/u;

/** Who signed for the freight, "货物已由【…】签收", as a delivery's row names them. */
const signerOf = (info: string): string => clean(/货物已由【([^】]{1,40})】签收/.exec(info)?.[1] ?? '', 80).replace(NO_NAME, '');

/** The town the freight goes to. */
const townOf = (value: unknown): string => {
  const town = typeof value === 'string' ? clean(value, 80) : '';
  return TOWN.test(town) ? town : '';
};

interface Row { readonly event: CarrierEvent; readonly at: number; readonly code: string; readonly city: string; readonly vehicle: boolean;
  readonly signer: string; readonly destination: string }

/** One row on its instant: `operationTime` is China's wall clock, which `centem` states to the minute in epoch seconds. */
function row(item: unknown, number: string): Row | undefined {
  if (!isRecord(item)) throw new SchemaError(PROVIDER, 'Dekun returned an invalid row');
  if (text(item, 'wayBillCode', 64).replace(/\s+/g, '').toUpperCase() !== number) throw new IndeterminateError(PROVIDER, 'Dekun answered for another waybill');
  const clock = text(item, 'operationTime', 40);
  const instant = CLOCK.test(clock) ? zonedTime(clock, 'yyyy-MM-dd HH:mm:ss', ZONE) : null;
  const { centem } = item;
  if (!instant || typeof centem !== 'number' || Math.floor(instant.timestamp / 60_000) * 60 !== centem) {
    throw new SchemaError(PROVIDER, 'Dekun returned a row time that disagrees with its clock');
  }
  const info = text(item, 'operationInfo', 400);
  const description = dekunWording(info);
  if (!description) return undefined;
  const code = text(item, 'operationType', 40);
  const city = text(item, 'cityName', 60);
  const location = city || text(item, 'operationPointName', 80);
  const stage = code ? dekunStage(code) : undefined;
  return {
    event: { time: instant.iso, description, ...(code ? { provider_code: code } : {}), ...(location ? { location } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) },
    at: instant.timestamp, code, city,
    // ZHONG_JIAO's GPS pings and positions typed in (MANUAL) carry their source; Dekun's own rows carry none.
    vehicle: text(item, 'trackingSource', 40) !== '',
    signer: stage === 'delivered' ? signerOf(info) : '',
    destination: townOf(item.destinationStationName),
  };
}

/**
 * The truck's positions worth keeping, oldest first: those taken while Dekun's own newest row before
 * them sends the freight on its way, and only where the town changes. A position after the freight
 * reached a branch is another truck's, and the four-hourly pings of a parked truck add nothing.
 */
function onTheRoad(rows: readonly Row[]): Row[] {
  const kept: Row[] = [];
  let moving = false;
  let town = '';
  for (const current of rows) {
    if (current.vehicle) {
      if (!moving || !current.city || current.city === town) continue;
    } else {
      moving = DEPARTURES.has(current.code);
    }
    kept.push(current);
    if (current.city) town = current.city;
  }
  return kept;
}

/**
 * The reply of `POST /goodsnew_detail_cx-num_<waybill>.html`: `status` 1 with the waybill's rows
 * newest first, or exactly `{"status":0,"result":[]}` for a waybill the tracker does not hold. Every
 * row must name the whole waybill asked and repeats the town the freight goes to
 * (`destinationStationName`). The staff who scanned (`operationMan`), the goods, their packing and
 * count are never read.
 */
export function parseDekun(payload: unknown, raw: string): CarrierResult {
  const number = normalizeDekunNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Dekun returned an invalid reply');
  const { status, result } = payload;
  if (status === 0 && Array.isArray(result) && result.length === 0 && Object.keys(payload).length === 2) {
    throw new NotFoundError(PROVIDER, 'Dekun holds no waybill under this number');
  }
  if (status !== 1) throw new IndeterminateError(PROVIDER, 'Dekun did not complete the lookup');
  if (!Array.isArray(result) || result.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Dekun returned an invalid history');
  if (!result.length) throw new IndeterminateError(PROVIDER, 'Dekun answered the lookup without rows');
  const rows = result.map(item => row(item, number)).filter((item): item is Row => item !== undefined);
  // The tracker lists rows newest first; ties keep that order, reversed.
  const oldestFirst = rows.reverse().sort((left, right) => left.at - right.at);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const { event } of onTheRoad(oldestFirst).reverse()) {
    const key = JSON.stringify([event.time, event.description, event.location]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, 'Dekun lists the waybill without a row', { reason: 'listed' });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const newestFirst = [...oldestFirst].reverse();
  const signer = stage === 'delivered' ? newestFirst.find(item => item.signer)?.signer : undefined;
  const destination = newestFirst.find(item => item.destination)?.destination;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    ...(destination ? { receiver_address: destination } : {}),
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}
