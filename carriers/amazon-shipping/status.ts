/**
 * Amazon Shipping status classification.
 *
 * The tracker sends several loosely related signals per row — a localized
 * string id (`swa_rex_detail_delivered`), an `eventCode` (`Delivered`), a
 * `subReasonCode`, and at shipment level a `trackingStatus`, a `status` and
 * `containerStatusTags`. They are folded into one lower-case, punctuation-free
 * key and matched as substrings, so `OUT_FOR_DELIVERY`, `outForDelivery` and
 * `swa_rex_ofd` all land on the same rule.
 *
 * Order matters: returns and failures are decided before the broad "delivered"
 * substring they contain, a return before the undeliverable or damaged parcel it
 * carries back, and delays before the transit words.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import type { Stage } from '../../generated/catalog.js';

export interface ClassifiedStatus {
  status: CarrierStatus;
  stage: Stage;
  description: string;
}

export const UNKNOWN_STATUS: ClassifiedStatus = {
  status: 'unknown',
  stage: 'in_transit',
  description: 'Amazon Shipping update',
};

/**
 * Amazon gave up delivering the parcel: its tracker says "We couldn't deliver your package" and
 * that it had to cancel the delivery, and its API that the parcel goes back to its seller. Not
 * an attempt at the door, after which Amazon tries again.
 */
export const UNDELIVERABLE: ClassifiedStatus = {
  status: 'exception',
  stage: 'exception',
  description: 'Undeliverable',
};

/** The parcel goes back, or has gone back, to its sender. */
export const RETURNING: ClassifiedStatus = {
  status: 'exception',
  stage: 'returned',
  description: 'Returning to sender',
};

/**
 * A customer's change to the shipment (`CustomerUpdate`, `swa_rex_detail_updated_by_customer`): no
 * movement. It stays unknown, so it never decides the parcel's status; the adapter gives its row
 * the stage of the scan before it.
 */
export const CUSTOMER_UPDATE: ClassifiedStatus = {
  status: 'unknown',
  stage: 'registered',
  description: 'Updated by the customer',
};

/** A late delivery: no exception, and no movement of its own. */
export const DELAYED: ClassifiedStatus = {
  status: 'in_transit',
  stage: 'in_transit',
  description: 'Delivery delayed',
};

/** Fold any provider signal into the comparison key: lower case, letters and digits only. */
export function statusKey(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, 200)
    .toLocaleLowerCase('en-US').replace(/[^a-z0-9]+/g, '');
}

function includesAny(value: string, candidates: string[]): boolean {
  return candidates.some((candidate) => value.includes(candidate));
}

/** Classify one or more provider signals; the first matching rule wins. */
export function classifyStatus(...values: unknown[]): ClassifiedStatus {
  const key = values.map(statusKey).filter(Boolean).join(' ');
  if (includesAny(key, [
    'returnedtoretailer',
    'returnedtomerchant',
    'returnedtoshopper',
    'returnedtoshipper',
    'returntosender',
    'returningtosender',
    'returnedtosender',
    'lostonreturn',
    // The tracker's statuses for a parcel going back, or gone back, after it could not be delivered,
    // was damaged or was refused (RETURNING_UNDELIVERABLE: "Returning to sender").
    'returningundeliverable',
    'returningdamaged',
    'returningrejected',
    'returnedundeliverable',
    'returneddamaged',
    'returnedrejected',
    // The scan that sends an undeliverable parcel back.
    'readyforreturn',
  ])) {
    return RETURNING;
  }
  if (includesAny(key, [
    'informationneeded',
    'addressproblem',
    'damaged',
    'destroyed',
    'rejected',
    'cancelled',
    'canceled',
    'lost',
  ])) {
    return { status: 'exception', stage: 'exception', description: 'Shipment exception' };
  }
  if (key.includes('undeliverable')) return UNDELIVERABLE;
  if (includesAny(key, [
    'deliveryattempted',
    'failedattempt',
    'unabletodeliver',
  ])) {
    return { status: 'exception', stage: 'failed_attempt', description: 'Delivery issue' };
  }
  if (includesAny(key, ['delayed', 'late'])) return DELAYED;
  if (includesAny(key, ['delivered'])) {
    return { status: 'delivered', stage: 'delivered', description: 'Delivered' };
  }
  if (includesAny(key, [
    'readyforpickup',
    'readyforcollection',
    'holdforpickup',
    'awaitingcustomerpickup',
  ])) {
    return {
      status: 'out_for_delivery',
      stage: 'ready_for_pickup',
      description: 'Ready for pickup',
    };
  }
  if (includesAny(key, ['outfordelivery', 'swarexofd'])) {
    return {
      status: 'out_for_delivery',
      stage: 'out_for_delivery',
      description: 'Out for delivery',
    };
  }
  if (includesAny(key, ['customs', 'clearance'])) {
    return { status: 'in_transit', stage: 'customs', description: 'In customs clearance' };
  }
  if (includesAny(key, [
    'pickupdone',
    'pickedup',
    'receivedfromseller',
    'receivedfromshipper',
    'acceptedbycarrier',
  ])) {
    return { status: 'in_transit', stage: 'accepted', description: 'Shipment picked up' };
  }
  if (includesAny(key, [
    'creationconfirmed',
    'labelcreated',
    'shippinglabelcreated',
    'shipmentcreated',
    'informationreceived',
    'registered',
  ])) {
    return {
      status: 'pending',
      stage: 'registered',
      description: 'Shipment information received',
    };
  }
  if (includesAny(key, ['updatedbycustomer', 'customerupdate'])) return CUSTOMER_UPDATE;
  if (includesAny(key, [
    'intransit',
    'swarexintransit',
    'received',
    'departed',
    'arrived',
    'sortcenter',
    'deliverycenter',
    'transport',
  ])) {
    return { status: 'in_transit', stage: 'in_transit', description: 'In transit' };
  }
  return UNKNOWN_STATUS;
}

export function amazonShippingStatus(value: unknown): CarrierStatus {
  return classifyStatus(value).status;
}

/**
 * What the map says about one scan: the adapter writes its own description for the rule that
 * classified the row, so that description stages it again. A row the rules read from a code
 * or string id the description does not name, an exception for one, stays open.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => {
    const classified = classifyStatus(wording);
    return classified.status === 'unknown' ? undefined : classified.stage;
  },
  gaps: [],
};
