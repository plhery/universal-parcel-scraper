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
  // The same for a product collected in exchange ("Prod replaced"), on its way to the seller.
  'REVERSAL REACHED SEL CITY': { status: 'in_transit', stage: 'in_transit' },
  // The round that takes such a product, or a parcel sent back, to the seller ("Dispatched for RTO"), not to the recipient.
  'OUT DELIVERY SELLER': { status: 'in_transit', stage: 'in_transit' },
  MANIFESTED: { status: 'pending', stage: 'registered' },
  // Delhivery's list of statuses: a shipment its seller has not handed over, a return pickup asked for, its day set,
  // the courier on the way to collect it, and one cancelled and closed.
  'NOT PICKED': { status: 'pending', stage: 'registered' },
  OPEN: { status: 'pending', stage: 'registered' },
  SCHEDULED: { status: 'pending', stage: 'registered' },
  'DISPATCHED FOR PICKUP': { status: 'pending', stage: 'registered' },
  CLOSED: { status: 'exception', stage: 'exception' },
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

/**
 * The current status can come as a token ("IN_TRANSIT") rather than words. A replacement's "Prod replaced" stays while the
 * collected product travels on to the seller: its remark is then the scan's, "Vehicle Departed" and no more "Pickup completed".
 */
export function classifyDelhiveryStatus(value: string, remark = ''): ClassifiedStatus | undefined {
  const label = value.toUpperCase().replaceAll('_', ' ');
  return statuses[label === 'PROD REPLACED' && remark && !/^pickup completed\b/i.test(remark) ? 'IN TRANSIT' : label];
}

// A round that ended without a delivery is told by the remark alone: "Delivery attempt missed: Recipient unavailable",
// "Delivery unsuccessful: Closed establishment".
// Delhivery's own list words the reasons shorter: nobody there, a closed office, a wrong address, a payment or a code not
// ready, another day asked for.
const MISSED = new RegExp(`^(?:${['delivery attempt missed', 'delivery unsuccessful', 'consignee unavailable', 'consignee moved', 'office/institute closed',
  'bad address', 'bad/incomplete address', 'address quality issue', 'payment not ready', 'payment mode', 'cheque data incorrect',
  'consignee asked for card', 'asked to reschedule', 'delivery date rescheduled', 'customer asked for open delivery', 'no id proof',
  'entry restricted area', 'otp code mismatch', 'otp not available'].join('|')})\\b`, 'i');
// The recipient refused or cancelled the parcel, or it is damaged or lost: another round will not deliver it.
const STOPPED = /^(?:customer refused to accept|consignee opened the package and refused|customer cancelled|otp verified cancellation|shipment (?:damaged|lost)$)/i;

/** A scan's status: its label's, and a missed or refused delivery where the remark of a waiting shipment tells one. */
export function classifyDelhiveryScan(label: string, remark: string): ClassifiedStatus | undefined {
  if (label.toUpperCase() !== 'PENDING') return classifyDelhiveryStatus(label, remark);
  if (STOPPED.test(remark)) return { status: 'exception', stage: 'exception' };
  return MISSED.test(remark) ? { status: 'exception', stage: 'failed_attempt' } : classifyDelhiveryStatus(label);
}

/**
 * A dated freight milestone's status. "Returned" is the day the seller has the shipment back; as the reply's status the same
 * word names a flow, whose parcel can still be travelling.
 */
export function classifyDelhiveryMilestone(label: string): ClassifiedStatus | undefined {
  return /^returned$/i.test(label) ? { status: 'exception', stage: 'returned' } : classifyDelhiveryStatus(label);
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
    const stage = (classifyDelhiveryScan(labelOf(wording), / \((.*)\)$/.exec(wording)?.[1] ?? '') ?? classifyDelhiveryMilestone(labelOf(wording)))?.stage;
    return stage === 'delivered' ? undefined : stage;
  },
  gaps,
  gapNote: (_code, wording) => gaps.find(gap => gap.wording === labelOf(wording))?.note,
};
