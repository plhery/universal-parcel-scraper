import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
// The labels of the tracking page, which keeps a picture for each one it knows, and the states of
// the seller tracking feed. A movement or a round on the way back to the sender is the return under
// way, an exception, as `returnLegStage` reads it for other carriers.
const STAGES: Readonly<Record<string, Stage>> = {
  'data received': 'registered', 'out for pickup': 'registered', outforpickup: 'registered', 'pickup scheduled': 'registered',
  'inscan pending': 'registered',
  picked: 'accepted', pickdone: 'accepted', 'pickup done': 'accepted', 'picked up': 'accepted', 'shipment picked': 'accepted',
  intransit: 'in_transit', 'in transit': 'in_transit', 'reached at destination': 'in_transit',
  'out for delivery': 'out_for_delivery', delivered: 'delivered', dlvd: 'delivered',
  undelivered: 'failed_attempt', 'customer not available': 'failed_attempt', 'door step delivery not attempted': 'failed_attempt',
  'wrong pincode': 'exception', 'shipment damaged': 'exception',
  'return undelivered': 'failed_attempt', 'rto undelivered': 'failed_attempt',
  rto: 'exception', 'return to origin': 'exception', 'return to origin intransit': 'exception', 'rto in transit': 'exception', 'reached at origin': 'exception',
  'return to origin out for delivery': 'exception', 'rto out for delivery': 'exception',
  'rto delivered': 'returned', 'return delivered': 'returned',
};
export function xpressbeesStage(raw: string): Stage | undefined {
  // The page treats "(HD) Out for Delivery" as the plain round.
  return STAGES[raw.toLowerCase().replace(/^\s*\(hd\)/, '').replace(/[-_]/g, ' ').trim().replace(/\s+/g, ' ')];
}

/**
 * What the map says about one scan: its state wording. Wording it does not list took the row's
 * category, which the stored scan does not keep, so it stays open; so does a bare delivery,
 * which is the return's when that category is a return to origin.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => (wording === 'delivered' ? undefined : xpressbeesStage(wording)),
  gaps: [{ wording: 'delivered', note: 'Delivered, or the return delivered to the sender when the row\'s category is a return to origin: the stored scan does not keep the category.' }],
};
