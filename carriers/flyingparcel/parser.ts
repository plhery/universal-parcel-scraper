import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { flyingParcelStage, statusMap } from './status.js';

export const PROVIDER = 'Flying Parcel';
export const CARRIER = 'flyingparcel';
// A waybill's reply is under two kilobytes.
export const FLYING_PARCEL_MAX_BYTES = 256 * 1024;

// Letters and digits with a digit: Flying Parcel's waybills, FX, seven digits and VAN on the sample.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// A clause that names a person or gives a phone. The tracker's own rows give none; a row it may relay could.
const CONTACT = /电话|手机|致电|快递员|派件员|揽收人|签收人|代收人|收件人|(?<![A-Z\d])\d{7,}/iu;
// Couriers in China the reply may name, as Chinese names them.
const COURIERS: readonly (readonly [RegExp, string])[] = [
  [/顺丰/u, 'sf-express'], [/中通/u, 'zto'], [/圆通/u, 'yto'], [/申通/u, 'sto'], [/韵达/u, 'yunda'], [/京东/u, 'jd-logistics'],
  [/邮政|EMS/iu, 'china-post'],
];
const MAX_ORDERS = 20;
const MAX_ROWS = 300;

/** A Flying Parcel waybill, without spaces or hyphens. */
export function normalizeFlyingParcelNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Flying Parcel waybills are 6 to 30 letters and digits');
  return number;
}

/** The reply's JSON; a bot check in its place is a challenge, anything else a changed reply. */
export function flyingParcelJson(body: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { cause });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
}

/** A row's text without any clause that names a person or gives a phone. */
export function flyingParcelText(value: string): string {
  const kept = clean(value.slice(0, 2000), 2000).split(/(?<=[，,；;。！!])/u).filter((clause) => !CONTACT.test(clause));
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

/** The courier in China and its number the reply names, when that courier's rules offer the number. */
function onward(company: unknown, reference: unknown, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  if (typeof company !== 'string' || typeof reference !== 'string') return {};
  const named = COURIERS.filter(([name]) => name.test(company)).map(([, carrier]) => carrier);
  const delivery = normalizeTrackingNumber(reference.slice(0, 64));
  if (named.length !== 1 || !/^[A-Z0-9]{8,40}$/.test(delivery) || delivery === number) return {};
  return (detectCarrierMatch(delivery).candidates as string[]).includes(named[0]!)
    ? { delivery_carrier: named[0]!, delivery_tracking_number: delivery } : {};
}

/**
 * The waybill's rows, newest first as the tracker lists them. A row keeps its wall clock alone:
 * the reply and the tracking page state no zone. A repeated row is read once.
 */
function rowsOf(logs: readonly unknown[]): CarrierEvent[] {
  if (logs.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
  const seen = new Set<string>();
  const read: { local: string; index: number; event: CarrierEvent }[] = [];
  for (const [index, log] of logs.entries()) {
    if (!isRecord(log) || typeof log.context !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const local = wallClock(log.time);
    const description = flyingParcelText(log.context);
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = flyingParcelStage(description);
    read.push({ local, index, event: {
      local_time: local, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  return read.sort((left, right) => (left.local < right.local ? 1 : left.local > right.local ? -1 : left.index - right.index))
    .map((row) => row.event);
}

/**
 * One waybill's history from `usr2/status`, `{code, msg, data}`, which the tracking page asks with
 * a list of numbers. `code` 200 with an empty `data` is the tracker's answer for a number it has
 * no waybill under; any other code is inconclusive. `data` lists each waybill by its
 * `workOrderCode`, which must be the number asked, with the courier in China (`courierCompany`,
 * `courierOrderCode`) and its rows in `workOrderLogs`.
 */
export function parseFlyingParcel(payload: unknown, raw: string): CarrierResult {
  const number = normalizeFlyingParcelNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(payload.data) || payload.data.length > MAX_ORDERS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!payload.data.length) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
  const order = (payload.data as unknown[]).find((entry) => isRecord(entry) && typeof entry.workOrderCode === 'string'
    && normalizeTrackingNumber(entry.workOrderCode) === number);
  if (!isRecord(order)) throw new SchemaError(PROVIDER, `${PROVIDER} did not answer for the waybill asked`);
  if (!Array.isArray(order.workOrderLogs)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const events = rowsOf(order.workOrderLogs);
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the waybill without a row`, { reason: 'listed' });
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...onward(order.courierCompany, order.courierOrderCode, number),
    events,
  };
}
