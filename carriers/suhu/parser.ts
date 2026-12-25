import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { jAndTGermanyCopyClock } from '../j-and-t-de/copies.js';
import { orderResult, orderScans, type OrderSite } from './orders.js';
import { suhuStage } from './status.js';

export const PROVIDER = 'Suhu Express';
// The home page is about 250 kB of site around the inline settings that hold the nonce.
export const SUHU_PAGE_MAX_BYTES = 1_000_000;
// A long history is a few kilobytes of JSON.
export const SUHU_MAX_BYTES = 256 * 1024;

// Suhu tracks parcels under its own order numbers and its lines' numbers, so
// the adapter takes any letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z\d]{8,40}$/;
// The settings the tracking form's script reads: the WordPress endpoint and the nonce it sends.
const SETTINGS = /\bsuhuLogistics\s*=\s*(\{[^;<]{1,4000}\})\s*;/;
// A firewall or bot check's page, which can come back with HTTP 200.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access denied)|_cf_chl_opt|cf-turnstile|challenge-platform/i;
// The answer for a number the tracker does not know: "Error: no matching order found".
const NOT_FOUND = /^错误信息[:：]\s*未查询到相应订单$/;
// The plugin's answer when Suhu's own tracking system does not answer it in time, which the next try often does.
const BUSY = /^Request failed, please try again later\.?$/i;
const MAX_ORDERS = 20;
const SITE: OrderSite = { provider: PROVIDER, code: /^\d{4}$/, stage: suhuStage };

/** A number for Suhu's tracker: eight to forty letters and digits, at least one a digit. */
export function normalizeSuhuNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Suhu Express tracks eight to forty letters and digits');
  return number;
}

/** The nonce the home page's tracking form sends, read from its inline settings. */
export function parseSuhuNonce(html: string): string {
  const settings = SETTINGS.exec(html);
  let parsed: unknown;
  try {
    parsed = settings ? JSON.parse(settings[1]!) : undefined;
  } catch {
    parsed = undefined;
  }
  const nonce = isRecord(parsed) ? parsed.nonce : undefined;
  if (typeof nonce === 'string' && /^[0-9a-f]{10}$/.test(nonce)) return nonce;
  if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Suhu Express answered with a block page');
  throw new SchemaError(PROVIDER, 'Suhu Express home page did not carry its tracking nonce');
}

/** A number the reply names, compared as the tracker echoes it. */
function compact(value: unknown): string {
  const text = cleanScalar(value);
  return text.length <= 64 ? normalizeTrackingNumber(text) : '';
}

/**
 * The line's number and its carrier, when the number is not the one asked and
 * one carrier's high-confidence rule claims it: the reply names no carrier.
 */
function handoff(order: Record<string, unknown>, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const reference = compact(order.trackNo) || compact(order.serviceNo);
  if (!/^[A-Z0-9]{4,40}$/.test(reference) || reference === number) return {};
  const detected = detectCarrierMatch(reference);
  return detected.confidence === 'high' && (detected.carrier as string) !== 'suhu'
    ? { delivery_carrier: detected.carrier, delivery_tracking_number: reference } : {};
}

/**
 * The reply of the tracking form's WordPress action: `{"success":true,"data":{"data":[...]}}`
 * with one order per number asked, each with Suhu's order number (`orderNo`), its line's
 * number (`trackNo`, `serviceNo`), the destination's code and the scans, newest first, each a
 * wall clock, a place, a wording and a four-digit code. An unknown number is
 * `{"success":false}` with a message that says no order matched. The order must be the number
 * asked. Its proof-of-delivery links are not kept.
 */
export function parseSuhu(payload: unknown, raw: string): CarrierResult {
  const number = normalizeSuhuNumber(raw);
  if (!isRecord(payload) || typeof payload.success !== 'boolean' || !isRecord(payload.data)) {
    throw new SchemaError(PROVIDER, 'Suhu Express returned an invalid envelope');
  }
  if (!payload.success) {
    const message = clean(payload.data.message, 200);
    if (NOT_FOUND.test(message)) throw new NotFoundError(PROVIDER);
    if (BUSY.test(message)) throw new IndeterminateError(PROVIDER, 'Suhu Express’s tracking system did not answer its site', { reason: 'carrier_unavailable' });
    throw new IndeterminateError(PROVIDER, 'Suhu Express did not complete the lookup');
  }
  const orders: unknown = payload.data.data;
  if (!Array.isArray(orders) || !orders.length || orders.length > MAX_ORDERS) {
    throw new SchemaError(PROVIDER, 'Suhu Express returned an invalid order list');
  }
  const order: unknown = (orders as unknown[]).find((candidate) => isRecord(candidate)
    && [candidate.orderNo, candidate.trackNo, candidate.serviceNo].some((value) => compact(value) === number));
  if (!isRecord(order)) throw new IndeterminateError(PROVIDER, 'Suhu Express answered for another shipment');
  const scans = orderScans(order, SITE);
  const partner = handoff(order, number);
  if (!scans.length) {
    if (cleanScalar(order.errorMsg)) throw new IndeterminateError(PROVIDER, 'Suhu Express answered the order with an error');
    // Suhu holds the order, with its line and destination, before the first scan.
    throw new NoHistoryError(PROVIDER, undefined, {
      reason: 'listed', deliveryCarrier: partner.delivery_carrier, deliveryTrackingNumber: partner.delivery_tracking_number,
    });
  }
  // J&T Express Germany's rows, copied in German, are on the offset those copies keep, not on the clock of the scans beside them.
  return { ...orderResult(order, scans.map(jAndTGermanyCopyClock)), ...partner };
}
