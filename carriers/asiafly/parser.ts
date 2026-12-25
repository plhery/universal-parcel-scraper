import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { orderResult, orderScans, type OrderSite } from '../suhu/orders.js';
import { asiaflyStage } from './status.js';

export const CARRIER = 'asiafly';
export const PROVIDER = 'Asiafly';
// A long history is a few kilobytes of JSON.
export const ASIAFLY_MAX_BYTES = 256 * 1024;

// The search takes any text. The adapter sends letters and digits with at least one digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z\d]{8,40}$/;
const MAX_ORDERS = 20;
const SITE: OrderSite = { provider: PROVIDER, code: /^[A-Z\d]{2,8}$/, stage: asiaflyStage };

/** A number for Asiafly's order search: eight to forty letters and digits, at least one a digit. */
export function normalizeAsiaflyNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Asiafly tracks eight to forty letters and digits');
  return number;
}

/**
 * The order search's reply: a list with one order per number it holds, each with its number (`orderNo`), its
 * destination's code and its scans. A number it does not hold is missing from the list. The order must name the
 * number asked.
 */
export function parseAsiafly(payload: unknown, raw: string): CarrierResult {
  const number = normalizeAsiaflyNumber(raw);
  if (!Array.isArray(payload) || payload.length > MAX_ORDERS || !payload.every(isRecord)) {
    throw new SchemaError(PROVIDER, 'Asiafly returned an invalid order list');
  }
  if (!payload.length) throw new NotFoundError(PROVIDER);
  const order = payload.find(({ orderNo }) => {
    const named = cleanScalar(orderNo);
    return named.length <= 64 && normalizeTrackingNumber(named) === number;
  });
  if (!order) throw new IndeterminateError(PROVIDER, 'Asiafly answered for another shipment');
  const scans = orderScans(order, SITE);
  if (scans.length) return orderResult(order, scans);
  if (cleanScalar(order.errorMsg)) throw new IndeterminateError(PROVIDER, 'Asiafly answered the order with an error');
  // The order is held before its first scan.
  throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
}
