import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { courierFields, type NamedCourier } from '../../core/result/courier.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { changwooStage, statusMap } from './status.js';

export const PROVIDER = 'Changwoo Air';
export const CARRIER = 'changwooair';
// A waybill's reply is a few kilobytes.
export const CHANGWOO_MAX_BYTES = 256 * 1024;
// The tracking form takes 10 to 15 characters; the public sample is CW and nine digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{10,15}$/;
// "2019-02-22 17:30:04": a wall clock without a zone.
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const MAX_ROWS = 300;
// A line that names or reaches a person: the delivery depot's courier and mobile, "派送员: … 010-…".
const CONTACT = /派送员|派件员|配送员|快递员|收件人|签收人|电话|手机|배송원|배송기사|기사|연락처|전화|\d{2,4}-\d{3,4}-\d{4}|\d{7,}/u;

// The courier's mobile on that line. The word before it is the delivery depot's name, not a person's.
const COURIER = /派送员\s*[:：]?[^\d\r\n]{0,60}(01\d-?\d{3,4}-?\d{4})(?!\d)/u;

/** A waybill on Changwoo Air's tracker, without spaces or hyphens. */
export function normalizeChangwooNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Changwoo Air waybills are 10 to 15 letters and digits');
  return number;
}

/** A reply that is not the tracker's JSON: a browser check, or a changed route. */
export function notJson(body: string): never {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
}

/** A row's text without the line that names the courier and the mobile. */
export function changwooText(value: string): string {
  const lines = value.replace(/<br\s*\/?>/giu, '\n').replace(/<[^>]*>/gu, ' ').split(/\r?\n/u);
  return clean(lines.map((line) => line.trim()).filter((line) => line && !CONTACT.test(line)).join(' '), 300);
}

/**
 * The rows of a reply. `{"checkresult":"no","message":"no data"}` is the tracker's answer for a waybill it does
 * not know; any other refusal is inconclusive.
 */
function readReply(payload: unknown): unknown[] {
  if (!isRecord(payload) || typeof payload.checkresult !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (payload.checkresult === 'no') {
    if (payload.message === 'no data' && payload.para1 == null) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  if (payload.checkresult !== 'ok') throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(payload.para1) || payload.para1.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  return payload.para1 as unknown[];
}

interface Read {
  readonly local: string;
  readonly tie: number;
  readonly event: CarrierEvent & { local_time: string };
  readonly courier: NamedCourier;
}

/**
 * Changwoo Air's history for one waybill, newest first: the reply of the tracking form, `{checkresult, para1}`,
 * whose rows are a code (`ARRIVE_TYPE`), a text naming the place (`detail`) and a wall clock without a zone
 * (`reg_dt`). The Shenzhen and the Seoul rows share that clock, so each keeps its wall clock alone. The reply does
 * not repeat the number; the tracker answers the whole number only, not a part of it or a longer one.
 */
export function parseChangwoo(payload: unknown, raw: string): CarrierResult {
  normalizeChangwooNumber(raw);
  const rows = readReply(payload);
  const seen = new Set<string>();
  const read: Read[] = [];
  for (const [index, entry] of rows.entries()) {
    if (!isRecord(entry) || typeof entry.detail !== 'string' || entry.detail.length > 4000 || typeof entry.reg_dt !== 'string'
      || !(typeof entry.ARRIVE_TYPE === 'number' && Number.isSafeInteger(entry.ARRIVE_TYPE)) && !(typeof entry.ARRIVE_TYPE === 'string' && /^\d{1,4}$/u.test(entry.ARRIVE_TYPE))) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    }
    const clock = CLOCK.exec(entry.reg_dt.trim());
    const local = clock ? `${clock[1]}T${clock[2]}` : '';
    const parsed = DateTime.fromISO(local, { zone: 'UTC' });
    if (!clock || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    }
    const code = String(entry.ARRIVE_TYPE);
    const description = changwooText(entry.detail);
    if (!description) continue;
    const key = JSON.stringify([local, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = changwooStage(code, description);
    const phone = COURIER.exec(entry.detail)?.[1];
    read.push({ local, tie: index, courier: phone ? { phone } : {}, event: {
      local_time: local, description, provider_code: code, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  if (!read.length) throw new NoHistoryError(PROVIDER);
  // The reply lists the rows newest first; equal clocks keep its order.
  const newestFirst = read.sort((left, right) => right.local.localeCompare(left.local) || left.tie - right.tie);
  const events = newestFirst.map((entry) => entry.event);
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
    ...courierFields(newestFirst.map((entry) => entry.courier)),
    events,
  };
}
