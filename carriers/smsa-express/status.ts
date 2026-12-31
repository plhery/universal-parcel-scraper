import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** A wording in lower case, with single spaces and no closing full stop, as the map keys it. */
export function smsaKey(wording: string): string {
  return wording.toLowerCase().replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
}

/**
 * The scans SMSA writes in English, on its page without a code and in its
 * app's service with one; the wording is the same in both. The delivery scan
 * is staged without its signer. A parcel waiting for its clearance,
 * held for duties or held for its customs papers before delivery is customs;
 * released by customs it moves on. `Picked Up` and the hub scans are the
 * former tracker's wording.
 */
const SCANS: ReadonlyMap<string, Stage> = new Map([
  ['shipment picked up from the shipper', 'accepted'],
  ['picked up', 'accepted'],
  // SMSA collecting the parcel from one of its retail centres after the pickup, before the origin facility.
  ['collected from retail', 'accepted'],
  ['shipment departed smsa origin facility', 'in_transit'],
  ['shipment received at smsa sorting facility', 'in_transit'],
  ['shipment departed smsa sorting facility', 'in_transit'],
  ['arrived hub facility', 'in_transit'],
  ['departed hub facility', 'in_transit'],
  ['shipment arrived at transit hub and will continue to the next destination', 'in_transit'],
  ['shipment departed origin country', 'in_transit'],
  ['shipment departed at the border - in transit to destination', 'in_transit'],
  ['shipment arrived at destination country - under clearance process', 'customs'],
  ['shipment on hold at customs - waiting to complete payment to customs', 'customs'],
  ['customs released', 'in_transit'],
  ['delivery on hold - waiting customs info/invoice completion', 'customs'],
  ['arrived delivery facility', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
  ['attempted delivery - consignee no response', 'failed_attempt'],
  ['attempted delivery - consignee mobile off', 'failed_attempt'],
  ['attempted delivery - consignee address is incorrect', 'failed_attempt'],
  // SMSA's spelling.
  ['attempted delivery - consignee conatct number is incorrect', 'failed_attempt'],
  // The courier's call before the doorstep, which the recipient's phone did not take: written with the missed delivery.
  ['call attempt - consignee mobile off', 'failed_attempt'],
  // The parcel sent back to an SMSA facility after the recipient asked for another address, then on through the
  // origin facility and the sorting facilities towards it: still on its way, not a return to the shipper.
  ['shipmet is being rerouted to new address', 'in_transit'],
  ['shipment is under return process to smsa facility', 'in_transit'],
  ['delivered', 'delivered'],
]);

/**
 * Wordings that go on with a place: the parcel waiting at a branch for the recipient, who was sent a text message,
 * followed by the branch's district, street and a map link.
 */
const FAMILIES: readonly [RegExp, Stage][] = [
  [/^awaiting consignee for collection\b/, 'ready_for_pickup'],
];

/** The stage the map gives a scan's wording, if it knows it. */
export function smsaScanStage(wording: string): Stage | undefined {
  const key = smsaKey(wording);
  return SCANS.get(key) ?? FAMILIES.find(([pattern]) => pattern.test(key))?.[1];
}

// Rows between the scans that are no movement, each with the map's note: SMSA's text message to the recipient, and the
// other day the recipient chose after a missed delivery.
const NOTICES: ReadonlyMap<string, string> = new Map([
  ['sms sent to consignee', "SMSA's text message to the recipient, not a movement: the parcel keeps the stage of the scan before it."],
  ['customer rescheduled delivery time', 'The other delivery day the recipient chose, not a movement: the parcel keeps the stage of the scan before it.'],
]);

/**
 * A scan's stage from the map, else from the shared wording rules; wording neither knows, and SMSA's notices,
 * which keep the stage of the scan before them, stay without one.
 */
export function smsaStage(wording: string): ClassifiedWording | null {
  if (NOTICES.has(smsaKey(wording))) return null;
  const mapped = smsaScanStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/**
 * The map reads the wording, which the page shares with the app's service;
 * the app's codes come in variants, such as one per side of a border. It
 * leaves none of it out on purpose.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => smsaScanStage(wording),
  gaps: [],
  gapNote: (_code, wording) => NOTICES.get(smsaKey(wording)),
};
