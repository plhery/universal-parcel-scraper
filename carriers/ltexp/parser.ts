import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { ltexpEnglish, ltexpStage, statusMap } from './status.js';

export const PROVIDER = 'Letian Express';
export const CARRIER = 'ltexp';
export const LTEXP_ORIGIN = 'https://www.ltexp.com.cn';
/** The lookup the home page's tracking box calls for one waybill. */
export const ltexpLookupUrl = (number: string): string =>
  `${LTEXP_ORIGIN}/PostalTrack.ashx?method=GetCanadaPost&number=${encodeURIComponent(number)}`;
// A waybill's reply is a few kilobytes.
export const LTEXP_MAX_BYTES = 256 * 1024;
const MAX_ROWS = 500;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// The delivering network's number: letters and digits, with a digit.
const ONWARD = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// A US scan's place ends with the town's ZIP code: "MODESTO, CA 95354".
const ZIP = /\s+\d{5}(?:-\d{4})?$/;
// The usual Chinese WAF pages and Cloudflare's, in place of the lookup's JSON.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|Denied by|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const NOT_FOUND = { success: 0, cnmessage: '未查询到轨迹信息', enmessage: 'No query to track information', order_id: 0 };

/** A Letian waybill as the tracking box takes it: letters and digits, such as `LTEXP` and ten digits then `YQ`. */
export function normalizeLtexpNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Letian waybills are 6 to 40 letters and digits');
  return number;
}

/** The lookup's JSON, which the server labels text/html, or the failure a page in its place stands for. */
export function ltexpJson(body: string): unknown {
  const text = body.replace(/^\uFEFF/, '');
  try {
    return JSON.parse(text);
  } catch {
    if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Letian answered with a browser check');
    if (/^\s*</.test(text)) throw new TransportError(PROVIDER, 'Letian answered with a page instead of the lookup');
    throw new SchemaError(PROVIDER, 'Letian returned an invalid reply');
  }
}

function text(record: JsonObject, key: string, max = 300): string {
  const value = record[key];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max * 4) throw new SchemaError(PROVIDER, 'Letian returned an invalid row field');
  return clean(value, max);
}

const isNotFound = (payload: JsonObject): boolean => Object.keys(payload).length === Object.keys(NOT_FOUND).length
  && Object.entries(NOT_FOUND).every(([key, value]) => payload[key] === value);

/** One row on its wall clock: the tracker states no zone, and its rows are China's or the destination's. */
function row(item: unknown): CarrierEvent | undefined {
  if (!isRecord(item)) throw new SchemaError(PROVIDER, 'Letian returned an invalid row');
  const clock = CLOCK.exec(text(item, 'track_occur_date', 40));
  const local = clock ? `${clock[1]}T${clock[2]}` : '';
  // Luxon rolls 24:00:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!clock || DateTime.fromISO(local, { zone: 'UTC' }).toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'Letian returned an invalid row time');
  }
  const wording = text(item, 'track_description', 300);
  const given = text(item, 'track_description_en', 300);
  if (!wording && !given) return undefined;
  const mapped = ltexpStage(wording) ?? ltexpStage(given);
  const worded = mapped ? undefined : classifyWording(given || wording, 'pending');
  const stage = mapped ? { stage: mapped, stage_source: 'carrier_map' }
    : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {};
  const code = text(item, 'track_code', 40);
  const location = text(item, 'track_area_description', 120).replace(ZIP, '');
  return { local_time: local, description: ltexpEnglish(wording) ?? (given || wording),
    ...(code ? { provider_code: code } : {}), ...(location ? { location } : {}), ...stage };
}

/**
 * The reply of `GET /PostalTrack.ashx?method=GetCanadaPost&number=<waybill>`: the waybill with its rows in
 * `cpInfo`, newest first, or exactly `NOT_FOUND` for a waybill the tracker does not hold. The reply must name
 * the whole waybill asked in `server_hawbcode`. Its numbers have the names of the rtb56 platform's reply, and
 * `NOT_FOUND` is that platform's answer: as there, `channel_hawbcode` is the delivering network's number,
 * without naming the network, unless it only repeats the shipper's reference, which is never told.
 */
export function parseLtexp(payload: unknown, raw: string): CarrierResult {
  const number = normalizeLtexpNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Letian returned an invalid reply');
  if (isNotFound(payload)) throw new NotFoundError(PROVIDER, 'Letian holds no waybill under this number');
  if ('success' in payload) throw new IndeterminateError(PROVIDER, 'Letian did not complete the lookup');
  const asked = payload.server_hawbcode;
  if (typeof asked !== 'string' || asked.replace(/\s+/g, '').toUpperCase() !== number) {
    throw new IndeterminateError(PROVIDER, 'Letian answered for another waybill');
  }
  const { cpInfo } = payload;
  if (cpInfo !== null && cpInfo !== undefined && (!Array.isArray(cpInfo) || cpInfo.length > MAX_ROWS)) {
    throw new SchemaError(PROVIDER, 'Letian returned an invalid history');
  }
  const code = (value: unknown) => typeof value === 'string' ? normalizeTrackingNumber(value.slice(0, 64)) : '';
  const onward = code(payload.channel_hawbcode);
  const partner = ONWARD.test(onward) && onward !== number && onward !== code(payload.shipper_hawbcode);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const event of (cpInfo ?? []).map(row)) {
    if (!event) continue;
    const key = JSON.stringify([event.local_time, event.description, event.location ?? '']);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, 'Letian lists the waybill without a row', { reason: 'listed' });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    ...(partner ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
