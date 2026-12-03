/**
 * Red Express's tracking window on redexpress.kg asks `GET www.expresscargo.cloud/api/users/get_invoice?invoice=<n>`,
 * the firm's own system. The reply is `{result}`: null for a number it does not hold, or one waybill,
 * `{number_id, flight_numder, status, country, adress, time, phones}`, which the window lists as the cargo, the trip,
 * the status, where it is, where it is handed out and its estimated arrival. There are no rows.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { redExpressStage } from './status.js';

export const CARRIER = 'red-express';
export const PROVIDER = 'Red Express';
export const RED_EXPRESS_MAX_BYTES = 64 * 1024;
// The window sends the waybill number as typed. Taken here as 4 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
// "05.12.2026" or "2026-12-05": a day, when the estimate is written as one.
const DAY = /^(?:(\d{1,2})\.(\d{1,2})\.(\d{4})|(\d{4})-(\d{2})-(\d{2}))$/;

/** A Red Express waybill number, upper case and without spaces. */
export function normalizeRedExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} waybill numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

function estimate(value: unknown): string | null {
  const match = DAY.exec(clean(value, 20));
  if (!match) return null;
  return match[1] ? calendarDay(Number(match[3]), Number(match[2]), Number(match[1])) : calendarDay(Number(match[4]), Number(match[5]), Number(match[6]));
}

/**
 * The reply for one number. A null or empty result is not found. A waybill that names another number is refused.
 * The status stages the parcel by the shared wording rules; the place it is handed out is kept as the pickup point and
 * an estimate written as a day as the expected delivery. The trip, the current place and the firm's phones are not
 * kept: the reply dates none of them.
 */
export function parseRedExpress(payload: unknown, raw: string): CarrierResult {
  const number = normalizeRedExpressNumber(raw);
  if (!isRecord(payload) || !('result' in payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  const found = Array.isArray(payload.result) ? payload.result : payload.result === null ? [] : [payload.result];
  if (found.length === 0) throw new NotFoundError(CARRIER, `${PROVIDER} has no waybill under this number`);
  if (found.length > 20 || !found.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid waybill`);
  const named = (waybill: Record<string, unknown>) => normalizeTrackingNumber(cleanScalar(waybill.number_id, 64));
  const waybill = found.find((item) => named(item) === number) ?? (found.length === 1 && !named(found[0]!) ? found[0] : undefined);
  if (!waybill) throw new IndeterminateError(CARRIER, `${PROVIDER} answered for another number`);
  const status = clean(waybill.status, 200);
  if (!status) throw new SchemaError(CARRIER, `${PROVIDER} returned a waybill without a status`);
  const worded = redExpressStage(status);
  const pickup = clean(waybill.adress, 300);
  const expected = estimate(waybill.time);
  return {
    status: worded ? languageStageStatus(worded.stage) : 'unknown',
    ...(worded ? { current_stage: worded.stage, current_stage_source: worded.source } : {}),
    last_status_text: status,
    last_update: null,
    expected_delivery: expected,
    ...(pickup ? { pickup_point: pickup } : {}),
    summary_only: true,
    events: [],
  };
}
