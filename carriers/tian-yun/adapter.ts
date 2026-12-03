/**
 * Tian Yun's order tracking page, `tianyun.com.my/index.php?route=information/order_tracking`, is an OpenCart store
 * page. For each number searched it loads `index.php?route=information/order_tracking/json&order_tracking_search=<n>`,
 * read by the shared order tracking reader.
 */
import type { CarrierResult } from '../../core/result/index.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { orderTrackingAdapter, orderTrackingNumber, OrderTrackingTracker, parseOrderTrackingReply, type OrderTrackingTenant } from './orderTracking.js';

export const TENANT: OrderTrackingTenant = {
  carrier: 'tian-yun',
  provider: 'Tian Yun',
  lookup: 'https://tianyun.com.my/index.php?route=information/order_tracking/json&order_tracking_search=',
  page: 'https://tianyun.com.my/index.php?route=information/order_tracking',
};

/** A Tian Yun number, upper case and without spaces. */
export const normalizeTianYunNumber = (raw: string): string => orderTrackingNumber(TENANT, raw);

/** The reply for one number, as the shared reader reads it. */
export const parseTianYunReply = (body: string, raw: string): CarrierResult => parseOrderTrackingReply(TENANT, body, raw);

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class TianYunTracker extends OrderTrackingTracker {
  constructor(options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    super(TENANT, options);
  }
}

export const adapter = orderTrackingAdapter(TENANT);
