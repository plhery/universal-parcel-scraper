/**
 * Shenghang's consolidation query, `shenghanggj.com/checkexpress`, is a jiyun.info OpenCart store page. For each number
 * searched it loads `/ordertrackingapi?s=json&order_tracking_search=<n>`, read by the shared order tracking reader.
 */
import { orderTrackingAdapter, type OrderTrackingTenant } from '../tian-yun/orderTracking.js';

export const TENANT: OrderTrackingTenant = {
  carrier: 'shenghang',
  provider: 'Shenghang International Logistics',
  lookup: 'https://www.shenghanggj.com/ordertrackingapi?s=json&order_tracking_search=',
  page: 'https://www.shenghanggj.com/checkexpress',
};

export const adapter = orderTrackingAdapter(TENANT);
