/**
 * Hermes Germany status classification.
 *
 * The public recipient service labels every history row with a stable
 * `parcelStatus` enum, so this carrier is mapped by code alone: no wording
 * rules, no language guessing. `description` is the fallback text used when the
 * row carries no `historyText` of its own.
 *
 * A code that is not in this map is deliberately left unclassified. Its scan
 * goes to the shared wording classifier, the adapter reports a shipment whose
 * latest scan it is as `unknown` rather than inventing a stage, and the sync
 * records the wording for review.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import type { Stage } from '../../generated/catalog.js';

export interface Milestone {
  stage: Stage;
  status: CarrierStatus;
  description: string;
}

function milestone(stage: Stage, status: CarrierStatus, description: string): Milestone {
  return { stage, status, description };
}

/** `parcelStatus` → milestone, read from the public recipient bundle on 2026-09-08. */
export const STATUSES: Record<string, Milestone> = {
  ANNOUNCED: milestone('registered', 'pending', 'Shipment announced to Hermes'),
  ORDER_INFO_RECEIVED: milestone('registered', 'pending', 'Shipment announced to Hermes'),
  PREANNOUNCED: milestone('registered', 'pending', 'Shipment announced to Hermes'),
  ATG_OUT_OF_WAREHOUSE: milestone('registered', 'pending', 'Sender preparing handover to Hermes'),
  // The sender's drop-off at a ParcelShop, which takes the parcel in for Hermes.
  PARCELSHOP_DROP_OFF: milestone('accepted', 'in_transit', 'Dropped off at a ParcelShop'),
  HANDED_OVER: milestone('accepted', 'in_transit', 'Shipment handed to Hermes'),
  HANDED_OVER_TO_HERMES: milestone('accepted', 'in_transit', 'Shipment handed to Hermes'),
  TAKEN_OVER_BY_HERMES: milestone('accepted', 'in_transit', 'Shipment collected by Hermes'),
  PICKED_UP: milestone('accepted', 'in_transit', 'Shipment collected by Hermes'),
  SHIPMENT_PICKED_UP: milestone('accepted', 'in_transit', 'Shipment collected by Hermes'),
  PARCELSHOP_COLLECTED_BY_DRIVER: milestone('accepted', 'in_transit', 'Shipment collected by Hermes'),
  ARRIVED_IN_DESTINATION_REGION: milestone('in_transit', 'in_transit', 'Shipment arrived in the destination region'),
  ARRIVED_AT_DEPOT: milestone('in_transit', 'in_transit', 'Shipment arrived at the depot'),
  ARRIVED_AT_DELIVERY_DEPOT: milestone('in_transit', 'in_transit', 'Shipment arrived at the delivery depot'),
  ARRIVED_IN_DESTINATION_REGION_V2: milestone('in_transit', 'in_transit', 'Shipment arrived in the destination region'),
  IN_TRANSIT: milestone('in_transit', 'in_transit', 'Shipment in transit'),
  SORTED: milestone('in_transit', 'in_transit', 'Shipment sorted at the hub'),
  // A parcel from abroad on its way to Hermes, before Hermes takes it over in Germany.
  INTERNATIONAL_TRANSIT: milestone('in_transit', 'in_transit', 'Shipment on its way to Hermes'),
  INTERNATIONAL_ARRIVED_IN_COUNTRY: milestone('in_transit', 'in_transit', 'Shipment arrived in the destination country'),
  INTERNATIONAL_SORTED: milestone('in_transit', 'in_transit', 'Shipment sorted in the destination country'),
  DELIVERY_TOUR_STARTED: milestone('out_for_delivery', 'out_for_delivery', 'Out for delivery'),
  OUT_FOR_DELIVERY: milestone('out_for_delivery', 'out_for_delivery', 'Out for delivery'),
  NEXT_STOP: milestone('out_for_delivery', 'out_for_delivery', 'Courier is at the next stop'),
  INTERNATIONAL_DELIVERY_TOUR_STARTED: milestone('out_for_delivery', 'out_for_delivery', 'Out for delivery'),
  DELIVERED: milestone('delivered', 'delivered', 'Delivered'),
  DELIVERED_HOMEDELIVERY: milestone('delivered', 'delivered', 'Delivered'),
  DELIVERED_INHOUSE: milestone('delivered', 'delivered', 'Delivered at the address'),
  DELIVERED_NEIGHBOUR: milestone('delivered', 'delivered', 'Delivered to a neighbour'),
  // Handed to an employee at the address, as at a business.
  DELIVERED_AT_EMPLOYEE: milestone('delivered', 'delivered', 'Delivered to an employee'),
  DELIVERED_DROPOFF: milestone('delivered', 'delivered', 'Delivered to the agreed safe place'),
  DELIVERED_MAILBOX: milestone('delivered', 'delivered', 'Delivered to the mailbox'),
  DELIVERED_PARCELSHOP: milestone('delivered', 'delivered', 'Collected at the ParcelShop'),
  PICKED_UP_BY_RECIPIENT: milestone('delivered', 'delivered', 'Collected by the recipient'),
  COLLECTED: milestone('delivered', 'delivered', 'Collected by the recipient'),
  PARCELSHOP_COLLECTED_BY_CUSTOMER: milestone('delivered', 'delivered', 'Collected at the ParcelShop'),
  INTERNATIONAL_DELIVERED: milestone('delivered', 'delivered', 'Delivered'),
  INTERNATIONAL_DELIVERED_SAFEPLACE: milestone('delivered', 'delivered', 'Delivered to a safe place'),
  // A Hermes Box is a pickup locker: the recipient takes the parcel out with
  // a pickup code within 72 hours, or it goes back to the sender.
  DELIVERED_PARCELBOX: milestone('ready_for_pickup', 'out_for_delivery', 'Ready for collection from the Hermes Box'),
  HBX_DEPOSITED_BY_DRIVER: milestone('ready_for_pickup', 'out_for_delivery', 'Ready for collection from the Hermes Box'),
  HBX_COLLECTED_BY_CUSTOMER: milestone('delivered', 'delivered', 'Collected from the Hermes Box'),
  READY_FOR_PICKUP: milestone('ready_for_pickup', 'out_for_delivery', 'Ready for collection'),
  PARCELSHOP_ITEMS_FOR_COLLECTION: milestone('ready_for_pickup', 'out_for_delivery', 'Ready for collection at the ParcelShop'),
  READY_FOR_COLLECTION: milestone('ready_for_pickup', 'out_for_delivery', 'Ready for collection'),
  PARCELSHOP_READY_FOR_COLLECTION: milestone('ready_for_pickup', 'out_for_delivery', 'Ready for collection at the ParcelShop'),
  // The round ran out of time before the parcel: nobody tried the recipient, and the next working day's round
  // carries it again.
  DELIVERY_ABORTED_LACK_OF_TIME: milestone('in_transit', 'in_transit', 'Not delivered today; another attempt follows on the next working day'),
  // After a round that did not meet the recipient, the parcel goes on to a ParcelShop nearby, whose own
  // PARCELSHOP_READY_FOR_COLLECTION says when it can be collected.
  REDIRECTED_TO_PARCELSHOP: milestone('in_transit', 'in_transit', 'On its way to a ParcelShop nearby for collection'),
  // Misrouted during the round and sent on again, "Das Gepäck wurde leider fehlgeleitet …": no attempt, the
  // delivery is delayed, and a sort follows.
  DELIVERY_FAILED_MISROUTED: milestone('in_transit', 'in_transit', 'Misrouted; on its way again, delivery delayed'),
  DELIVERY_FAILED: milestone('failed_attempt', 'exception', 'Delivery attempt unsuccessful'),
  DELIVERY_FAILED_ADDRESS_PROBLEM: milestone('failed_attempt', 'exception', 'Delivery address not found'),
  DELIVERY_FAILED_NOT_MET_1X: milestone('failed_attempt', 'exception', 'Recipient not met; another attempt follows'),
  DELIVERY_FAILED_NOT_MET_2X: milestone('failed_attempt', 'exception', 'Recipient not met a second time; another attempt follows'),
  DELIVERY_FAILED_NOT_MET_3X: milestone('failed_attempt', 'exception', 'Recipient not met three times; book a delivery within 10 days or the parcel goes back'),
  // The parcel goes back to the sender, whose return scan follows, unless Hermes takes it out again.
  DELIVERY_FAILED_NOT_MET_4X: milestone('failed_attempt', 'exception', 'Recipient not met; the parcel goes back to the sender'),
  INTERNATIONAL_DELIVERY_FAILED: milestone('failed_attempt', 'exception', 'Delivery attempt unsuccessful'),
  INTERNATIONAL_DELIVERY_FAILED_ADDRESS: milestone('failed_attempt', 'exception', 'Delivery address not found'),
  INTERNATIONAL_DELIVERY_FAILED_NOT_MET: milestone('failed_attempt', 'exception', 'Recipient not met'),
  INTERNATIONAL_PUDO_READY_FOR_COLLECTION: milestone('ready_for_pickup', 'out_for_delivery', 'Ready for collection at a parcel shop'),
  INTERNATIONAL_PUDO_NOT_COLLECTED: milestone('exception', 'exception', 'Not collected from the parcel shop'),
  INTERNATIONAL_UNDELIVERABLE: milestone('exception', 'exception', 'Shipment not deliverable'),
  NOT_DELIVERABLE: milestone('exception', 'exception', 'Shipment not deliverable'),
  UNKNOWN_WHEREABOUTS: milestone('exception', 'exception', 'Shipment whereabouts unknown'),
  RETURN_TO_SENDER: milestone('exception', 'exception', 'Returning to sender'),
  RETURN_DELIVERED_TO_SENDER: milestone('returned', 'exception', 'Returned to sender'),
  RETURN: milestone('exception', 'exception', 'Returning to sender'),
  RETOURE_DELIVERED: milestone('returned', 'exception', 'Returned to sender'),
  // A return parcel prepared at a hub, "Die Retoure wurde in … für den Weiterversand vorbereitet": a customer's own
  // return, dropped off at a ParcelShop, on its way to the merchant. After a failed delivery it is an exception.
  RETOURE_SORTED: milestone('in_transit', 'in_transit', 'Return sorted on its way to the sender'),
  // The rest of a customer's own return: announced, dropped off at a ParcelShop ("Die Retoure wurde im … PaketShop …
  // abgegeben"), which takes it in, and out for delivery to the merchant.
  RETOURE_ANNOUNCED: milestone('registered', 'pending', 'Return announced to Hermes'),
  RETOURE_DROP_OFF: milestone('accepted', 'in_transit', 'Return dropped off at a ParcelShop'),
  RETOURE_IN_DELIVERY: milestone('out_for_delivery', 'out_for_delivery', 'Return out for delivery to the sender'),
};

// Delivery preference bookings (a safe place, a ParcelShop, a delivery day, another address) record the
// recipient's wish, not a movement, and must never move the parcel backwards.
export const IGNORED_BOOKING_STATUS = new Set(['EDL_BOOKED_DROPOFF', 'EDL_BOOKED_PARCELSHOP', 'EDL_BOOKED_DAY', 'EDL_BOOKED_NEW_ADDRESS', 'EDL_BOOKED_NEIGHBOUR']);

/**
 * A parcel abroad its recipient did not collect from the parcel shop goes back: a later
 * `INTERNATIONAL_DELIVERED` is its hand-over on the way to the sender, not a delivery.
 */
export const NOT_COLLECTED_ABROAD = 'INTERNATIONAL_PUDO_NOT_COLLECTED';
export const DELIVERED_ABROAD = 'INTERNATIONAL_DELIVERED';
export const RETURN_HANDOVER = milestone('exception', 'exception', 'Returning to sender');

/**
 * A parcel from abroad on its way to Hermes (`INTERNATIONAL_TRANSIT`) is already moving with its line, so Hermes
 * taking it over afterwards is the line's hand-over, in transit, not the parcel's acceptance.
 */
export const ON_ITS_WAY = 'INTERNATIONAL_TRANSIT';
export const TAKEOVER: ReadonlySet<string> = new Set(['TAKEN_OVER_BY_HERMES', 'HANDED_OVER', 'HANDED_OVER_TO_HERMES']);
export const LINE_HANDOVER = milestone('in_transit', 'in_transit', 'Shipment taken over by Hermes');

/** A return parcel's sorting and delivery round, and the stages that make it a parcel sent back rather than a customer's own return. */
export const RETURN_LEG: ReadonlySet<string> = new Set(['RETOURE_SORTED', 'RETOURE_IN_DELIVERY']);
export const SENT_BACK: ReadonlySet<string> = new Set<Stage>(['failed_attempt', 'exception', 'returned']);
/** Codes whose wording announces another round on the next working day. */
export const NEXT_WORKING_DAY: ReadonlySet<string> = new Set(['DELIVERY_FAILED_NOT_MET_1X', 'DELIVERY_FAILED_NOT_MET_2X', 'DELIVERY_ABORTED_LACK_OF_TIME']);
/** Codes that say the parcel goes back to its sender: the hubs that prepare it afterwards are on the way back. */
export const GOING_BACK: ReadonlySet<string> = new Set(['DELIVERY_FAILED_NOT_MET_4X', 'RETURN_TO_SENDER', 'RETURN']);

/**
 * Vinted's sales abroad travel through Hermes as returns to Vinted's hub in the buyer's country, "Die Retoure wurde dem
 * Absender Vinted - FR erfolgreich übergeben" ("…handed over to the sender Vinted - FR"). Handing the parcel to that hub
 * passes it on to Vinted's delivery there, in transit: it has not gone back to anyone.
 */
export const RETOURE_DELIVERED = 'RETOURE_DELIVERED';
const VINTED_HUB = /\b(?:dem Absender|to the sender) Vinted - [a-z]{2}\b/i;
export const VINTED_HANDOVER = milestone('in_transit', 'in_transit', "Handed over to Vinted's delivery abroad");

/** The milestone for a row, by its `parcelStatus` and the carrier's wording of it. */
export function hermesGermanyRowMilestone(parcelStatus: string, wording: string): Milestone | undefined {
  return parcelStatus === RETOURE_DELIVERED && VINTED_HUB.test(wording) ? VINTED_HANDOVER : hermesGermanyMilestone(parcelStatus);
}

/** The code for a parcel put into a Hermes Box, which waits there for its recipient. */
export const IN_PARCELBOX = 'DELIVERED_PARCELBOX';

/** The code for a parcel its recipient took out of a Hermes Box. */
export const TAKEN_FROM_PARCELBOX = 'HBX_COLLECTED_BY_CUSTOMER';

/** The code for a parcel left at the safe place agreed with its recipient. */
export const IN_SAFE_PLACE = 'DELIVERED_DROPOFF';

/** Codes for a parcel the recipient collected at a ParcelShop or from a Hermes Box. */
export const COLLECTED_AT_POINT: ReadonlySet<string> = new Set(['PARCELSHOP_COLLECTED_BY_CUSTOMER', 'DELIVERED_PARCELSHOP', TAKEN_FROM_PARCELBOX]);

/** The milestone for a `parcelStatus`, or undefined when the code is not mapped. */
export function hermesGermanyMilestone(parcelStatus: string): Milestone | undefined {
  return Object.hasOwn(STATUSES, parcelStatus) ? STATUSES[parcelStatus] : undefined;
}

/** What the map says about one row by its `parcelStatus`, the provider code every row carries. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? hermesGermanyRowMilestone(code, wording)?.stage : undefined),
  gaps: [...IGNORED_BOOKING_STATUS].map((code) => ({
    code,
    note: "The recipient's delivery preference, not a movement: the parcel keeps the stage of the scan before it, and the adapter drops the row so it cannot move the parcel backwards.",
  })),
};
