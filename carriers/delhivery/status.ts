import type { ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const statuses: Record<string, ClassifiedStatus> = {
  DELIVERED: { status: 'delivered', stage: 'delivered' },
  'OUT FOR DELIVERY': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  // The current status as a token, OUT_DELIVERY, beside the out-for-delivery milestone.
  'OUT DELIVERY': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'IN TRANSIT': { status: 'in_transit', stage: 'in_transit' },
  'IN TRANSIT FOR RETURN': { status: 'in_transit', stage: 'in_transit' },
  'ON THE WAY': { status: 'in_transit', stage: 'in_transit' },
  // The freight milestone after "On the Way": the shipment reached the destination's city.
  'REACHED DEST CITY': { status: 'in_transit', stage: 'in_transit' },
  // At the facility near the recipient, waiting for a round ("Package arrived at facility near you").
  PENDING: { status: 'in_transit', stage: 'in_transit' },
  // The scan of the out-for-delivery milestone.
  DISPATCHED: { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'PICKED UP': { status: 'in_transit', stage: 'accepted' },
  // A replacement's reverse pickup done: the courier collected the product being replaced ("Pickup completed").
  'PROD REPLACED': { status: 'in_transit', stage: 'accepted' },
  // The freight milestone after the pickup once the shipment goes back to the seller: Delhivery relabels
  // its "On the Way" so, keeping that milestone's date, and dates no attempt.
  UNDELIVERED: { status: 'exception', stage: 'exception' },
  // The freight milestone after it, on the day the seller gets the shipment back: the return's own round.
  'OUT FOR RETURN': { status: 'exception', stage: 'exception' },
  // The status of a returning shipment that reached the seller's city.
  'REACHED SEL CITY': { status: 'in_transit', stage: 'in_transit' },
  MANIFESTED: { status: 'pending', stage: 'registered' },
  // A shipment booked and not yet collected, as a token, with no scan before it.
  'WAITING PICKUP': { status: 'pending', stage: 'registered' },
  'RTO DELIVERED': { status: 'exception', stage: 'returned' },
  'DELIVERED SELLER': { status: 'exception', stage: 'returned' },
  // Return to origin and a customer return, each scanned on delivery to the seller.
  RTO: { status: 'exception', stage: 'returned' },
  DTO: { status: 'exception', stage: 'returned' },
  LOST: { status: 'exception', stage: 'exception' },
  CANCELLED: { status: 'exception', stage: 'exception' },
  CANCELED: { status: 'exception', stage: 'exception' },
};

// The current status can come as a token ("IN_TRANSIT") rather than words.
export function classifyDelhiveryStatus(value: string): ClassifiedStatus | undefined {
  return statuses[value.toUpperCase().replaceAll('_', ' ')];
}

// A round that ended without a delivery is told by the remark alone: "Delivery attempt missed: Recipient unavailable",
// "Delivery unsuccessful: Closed establishment".
const MISSED = /^delivery (?:attempt missed|unsuccessful)\b/i;

/** A scan's status: its label's, and a missed delivery where the remark of a waiting shipment tells one. */
export function classifyDelhiveryScan(label: string, remark: string): ClassifiedStatus | undefined {
  return label.toUpperCase() === 'PENDING' && MISSED.test(remark) ? { status: 'exception', stage: 'failed_attempt' } : classifyDelhiveryStatus(label);
}

const gaps = [
  { wording: 'delivered', note: 'Delivered to the recipient, or to the seller when its scan type or the shipment\'s flow is a return: the stored scan does not keep either.' },
  { wording: 'pickup', note: 'The bare "PICKUP" status token, before the next scan: it does not say whether the courier is yet to collect the parcel or has collected it.' },
];

/** A scan's label without the remark that follows it in brackets. */
const labelOf = (wording: string) => wording.replace(/ \(.*\)$/, '');

/**
 * What the map says about one scan: its label, as the adapter classifies it. A delivery on the
 * return leg reaches the seller, and the stored scan does not keep the leg, so it stays open.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => {
    const stage = classifyDelhiveryScan(labelOf(wording), / \((.*)\)$/.exec(wording)?.[1] ?? '')?.stage;
    return stage === 'delivered' ? undefined : stage;
  },
  gaps,
  gapNote: (_code, wording) => gaps.find(gap => gap.wording === labelOf(wording))?.note,
};
