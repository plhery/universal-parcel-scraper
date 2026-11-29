import { DateTime } from 'luxon';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { adiStage, statusMap } from './status.js';

export const PROVIDER = 'ADIExpress';
export const CARRIER = 'adiexpress';
// An order's reply is a few kilobytes.
export const ADI_MAX_BYTES = 512 * 1024;
// BT and ten digits on the public sample; the tracker takes any order number.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
// The tracker's answer for an order it does not know: "no logistics information for your number yet".
const NOT_FOUND = '暂未查到与您单号相关的物流信息';
// "2018-05-31 19:14:06": a wall clock without a zone.
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const MAX_ROWS = 300;
// The city a row leads with: "【法国巴黎】航空运输途中".
const PLACE = /^【([^【】]{1,40})】/u;

/** An order on ADIExpress's tracker, without spaces or hyphens. */
export function normalizeAdiNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'ADIExpress orders are 6 to 30 letters and digits');
  return number;
}

/** A reply that is not the tracker's JSON: a browser check, or a changed route. */
export function notJson(body: string): never {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
}

/**
 * The order and its rows. `{"status":"failed","code":400,"message":"暂未查到…","data":[]}` is the tracker's answer
 * for an order it does not know; any other refusal is inconclusive.
 */
function readReply(payload: unknown): { onward: string; rows: unknown[] } {
  if (!isRecord(payload) || typeof payload.status !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (payload.status !== 'success' || payload.code !== 200) {
    if (payload.status === 'failed' && payload.message === NOT_FOUND && Array.isArray(payload.data) && !payload.data.length) {
      throw new NotFoundError(PROVIDER, `${PROVIDER} has no order under this number`);
    }
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  const data = payload.data;
  if (!isRecord(data) || !Array.isArray(data.routes) || data.routes.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const onward = typeof data.show_no === 'string' && data.show_no.length <= 64 ? normalizeTrackingNumber(data.show_no) : '';
  return { onward, rows: data.routes as unknown[] };
}

/** The onward carrier and its number, when the order names a number detection gives to one carrier. */
function handoffOf(onward: string, number: string): { carrier: string; number: string } | null {
  if (!/^[A-Z0-9]{8,40}$/.test(onward) || onward === number) return null;
  const match = detectCarrierMatch(onward);
  return match.carrier !== 'unknown' && match.confidence === 'high' ? { carrier: match.carrier, number: onward } : null;
}

interface Read {
  readonly local: string;
  readonly tie: number;
  readonly event: CarrierEvent & { local_time: string };
}

/**
 * ADIExpress's history for one order, newest first: the reply of etrackie's `v2/frontend/track`, whose rows are a
 * text led by the city (`context`) and a wall clock without a zone (`time`). The rows keep their wall clock alone.
 * The reply does not repeat the number; it names the onward number (`show_no`), which becomes the delivery
 * tracking number when detection gives it to one carrier. A row's `comment` is left out.
 */
export function parseAdi(payload: unknown, raw: string): CarrierResult {
  const number = normalizeAdiNumber(raw);
  const { onward, rows } = readReply(payload);
  const seen = new Set<string>();
  const read: Read[] = [];
  for (const [index, entry] of rows.entries()) {
    if (!isRecord(entry) || typeof entry.context !== 'string' || entry.context.length > 4000 || typeof entry.time !== 'string') {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    }
    const clock = CLOCK.exec(entry.time.trim());
    const local = clock ? `${clock[1]}T${clock[2]}` : '';
    const parsed = DateTime.fromISO(local, { zone: 'UTC' });
    if (!clock || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    }
    const description = clean(entry.context.replace(/<[^>]*>/gu, ' '), 300);
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const place = PLACE.exec(description)?.[1]?.trim();
    const staged = adiStage(description);
    read.push({ local, tie: index, event: {
      local_time: local, ...(place ? { location: place } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  if (!read.length) throw new NoHistoryError(PROVIDER);
  // The reply lists the rows newest first; equal clocks keep its order.
  const events = read.sort((left, right) => right.local.localeCompare(left.local) || left.tie - right.tie).map((entry) => entry.event);
  const handoff = handoffOf(onward, number);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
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
