import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The `delivery_status` values Relay's tracking app knows, which are also each
 * scan's `status`. A code the app does not know falls to the wording rules.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['order_created', 'registered'], // The shipper has told Relay about the parcel.
  ['awaiting_parcel_drop_off', 'registered'], // The seller has still to drop the parcel off at a shop.
  ['processed_at_gateway', 'in_transit'], // On its way to Relay's warehouse, as the page puts it.
  ['entered_relay_network', 'in_transit'], // Also on its way to Relay's warehouse.
  ['received_at_pitstop', 'accepted'], // The seller dropped the parcel off at a Relay shop.
  ['driver_collected_parcel_from_pitstop', 'in_transit'], // A courier took it from that shop.
  ['received_from_shipper', 'in_transit'], // At Relay's sorting warehouse.
  ['scheduled', 'in_transit'], // Given a delivery route.
  ['collection_expired_converted_to_delivery', 'in_transit'], // Not collected in time; it goes to the recipient's address instead.
  ['home_delivery_restored', 'in_transit'], // The collection asked for is off; it goes to the recipient's address after all.
  ['out_for_delivery', 'out_for_delivery'],
  ['delivered', 'delivered'],
  ['awaiting_customer_collection', 'ready_for_pickup'], // Waiting at the shop.
  ['collected_by_customer', 'delivered'], // Collected from the shop.
  ['delivery_failed_will_reattempt', 'failed_attempt'],
  ['reattempting_delivery', 'failed_attempt'], // The page shows the failed delivery with a new attempt to come.
  ['manifested_not_received', 'exception'], // Announced by the shipper but never handed over.
  ['cancelled', 'exception'],
  ['lost_in_transit', 'exception'],
  ['discarded', 'exception'],
  ['return_to_sender_pending', 'returned'],
  ['returning_to_sender', 'returned'],
  ['customer_rejected_rts_pending', 'returned'], // Refused by the recipient; the return is to come.
  ['hsc_received_rts_parcel', 'returned'], // The return reached Relay's warehouse.
  ['rts_parcel_dispatched', 'returned'], // Sent back to the sender.
  ['rts_failed', 'exception'], // The return did not reach the sender.
]);

// A delay and the recipient's choice of a collection leave the parcel where its previous scan put it.
const NOTICES: ReadonlySet<string> = new Set(['delayed', 'customer_collection_delayed', 'preparing_customer_collection']);

// Why Relay sends a parcel back (`rts_reason`), in the words its tracking app gives each code.
const RETURN_REASONS: ReadonlyMap<string, string> = new Map([
  ['delivery_failed', 'One or more unsuccessful delivery attempts'],
  ['max_attempts_exceeded', "We couldn't deliver your order after multiple attempts"],
  ['collection_expired', "It wasn't collected in time"],
  ['oversized_parcel', 'Your order is too large for us to deliver'],
  ['damaged', 'Your order was damaged in transit'],
  ['customer_request', 'Your order is being returned as requested'],
  ['address_change_not_possible', "We couldn't deliver to the newly provided address"],
  ['address_not_found', "We couldn't find this address"],
  ['outside_service_area', "We can't deliver to this address"],
  ['address_problem', "There's a problem with this address"],
]);

// What the app says of a delay by its `delayed_reason`.
const DELAY_REASONS: ReadonlyMap<string, string> = new Map([
  ['did_not_attempt', "Sorry, we couldn't deliver your parcel"],
  ['not_out_for_delivery', "Sorry, we couldn't deliver your parcel"],
  ['not_delivered', "Your courier wasn't able to deliver it"],
]);

/** The app's words for the reason of a return; a code it does not word gives none. */
export const relaytechReturnReason = (reason: unknown): string | undefined => RETURN_REASONS.get(String(reason));

/** The app's words for the reason of a delay. */
export const relaytechDelayReason = (reason: unknown): string | undefined => DELAY_REASONS.get(String(reason));

/** The stage Relay's statuses give a code. */
export function relaytechMappedStage(code: string): Stage | undefined {
  return CODES.get(code.toLowerCase());
}

/** A scan's stage: its code, else the shared wording rules, else nothing. A notice has none. */
export function relaytechStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = relaytechMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (NOTICES.has(code.toLowerCase())) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? relaytechMappedStage(code) : undefined),
  gaps: [
    { code: 'preparing_customer_collection', note: 'The collection the recipient chose; the parcel is where its previous scan put it.' },
    { code: 'delayed', note: 'A delay notice; the parcel is where its previous scan put it.' },
    { code: 'customer_collection_delayed', note: 'A delay before the parcel reaches its collection shop; it is where its previous scan put it.' },
  ],
};
