import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseJAndTOperation } from '../j-and-t-middle-east/parser.js';
import { jAndTEgStage } from './status.js';

export const PROVIDER = 'J&T Express Egypt';
export const J_AND_T_EG_ZONE = 'Africa/Cairo';
// The waybill the tracking page takes: JEG and twelve digits.
const NUMBER = /^JEG\d{12}$/;

/** A waybill for J&T Express Egypt's tracker, in upper case; anything else is not one it issues. */
export function normalizeJAndTEgNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'J&T Express Egypt waybills are JEG and twelve digits');
  return number;
}

/**
 * The reply of `getDetailByWaybillNo` for one waybill and its phone digits, which J&T Express Middle East's
 * tracker gives in the same form. The scan times are read at the offset the request asked for, in minutes,
 * and shown in Egypt's time.
 */
export const parseJAndTEg = (payload: unknown, raw: string, requestOffset: number): CarrierResult => parseJAndTOperation(payload, raw,
  { provider: PROVIDER, normalize: normalizeJAndTEgNumber, requestOffset, zone: J_AND_T_EG_ZONE, stage: jAndTEgStage });
