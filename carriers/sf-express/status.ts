import type { ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const DELIVERED: ClassifiedStatus = { stage: 'delivered', status: 'delivered' };
const TRANSIT: ClassifiedStatus = { stage: 'in_transit', status: 'in_transit' };
const EXCEPTION: ClassifiedStatus = { stage: 'exception', status: 'exception' };
const RETURNED: ClassifiedStatus = { stage: 'returned', status: 'exception' };
const REASONS = new Map<string, ClassifiedStatus>([['1', DELIVERED], ['2', EXCEPTION], ['3', TRANSIT], ['4', RETURNED], ['6', EXCEPTION]]);
// Code 70 is read by its reason. The frontend groups reasons 5, 7 and 65 with
// the delivery round; the remarks of the others say an address the courier
// could not reach, or a parcel left at a post office or pickup point for the
// recipient.
const UNDELIVERED = new Map<string, ClassifiedStatus>([
  ...['5', '7', '65'].map((reason) => [reason, { stage: 'out_for_delivery', status: 'out_for_delivery' } as const] as const),
  ['4', { stage: 'failed_attempt', status: 'exception' }],
  ['222', { stage: 'ready_for_pickup', status: 'out_for_delivery' }],
]);
// Without a reason it knows, code 70 is read by its remark: the courier waits at a receiving
// warehouse that inspects the parcel before it accepts it, or for the warehouse's receiving fee
// to be confirmed or paid in advance, the step before the delivery.
// A remark that says the delivery failed is a failed attempt whatever group its reason is in: the courier
// could not reach the recipient, and the delivery is to be rescheduled.
// So is one that says the shipment cannot be delivered, its customer's phone number vacant, and waits for a second delivery.
const FAILED_REMARK = /^(?:Delivery failed\b|The shipment cannot be delivered \(due to vacant number of the customer\))/i;
const UNDELIVERED_REMARKS: readonly (readonly [RegExp, ClassifiedStatus])[] = [
  [/^The shipment has arrived at the warehouse and is waiting for inspection and acceptance\b/i, { stage: 'out_for_delivery', status: 'out_for_delivery' }],
  [/^The customer service representative confirms the inbound service expenses or pays the service expenses in advance\b/i,
    { stage: 'out_for_delivery', status: 'out_for_delivery' }],
];
const SUMMARY = new Map<string, ClassifiedStatus>([['2', EXCEPTION], ['3', TRANSIT], ['4', RETURNED], ['5', EXCEPTION], ['6', EXCEPTION], ['99', TRANSIT], ['100', DELIVERED]]);

// The official Taiwan frontend's operation-code groups, plus codes observed in
// its public route response whose remarks settle them. The warehouse
// "delivered" group means dispatched. Code 99 is read by its remark.
const CODES = new Map<string, ClassifiedStatus>([
  ...['80', '980'].map((code) => [code, DELIVERED] as const),
  ...['50', '54', '950'].map((code) => [code, { stage: 'accepted', status: 'in_transit' } as const] as const),
  ...['44', '34', '122', '123', '630', '640', '83', '47', '634', '125', '204']
    .map((code) => [code, { stage: 'out_for_delivery', status: 'out_for_delivery' } as const] as const),
  ...['14', '30', '31', '36', '105', '106', '88', '89', '205', '201', '206', '646', '202', '626']
    .map((code) => [code, TRANSIT] as const),
  // In transit, on the road, on a flight or at a stopover, departed or arrived. 306 says the truck is held up by traffic
  // between its long-distance runs (310) but on the best route.
  ...['98', '208', '649', '310', '306', '115', '116', '302', '305', '570'].map((code) => [code, TRANSIT] as const),
  // Departed from one place on the way to a distribution centre (690), and arrived at one (691, 快件到达).
  ...['690', '691'].map((code) => [code, TRANSIT] as const),
  // An international leg: departed from or arrived at a transit place on a flight, and waiting at one.
  ...['10', '11', '1105', '1106'].map((code) => [code, TRANSIT] as const),
  // The destination's delivering partner holding the parcel at its depots after the import clearance, in the same
  // words as 1105 ("Shipment in transit at 【HU,Budapest】, please wait in patience").
  ...['230', '231'].map((code) => [code, TRANSIT] as const),
  // A distribution centre's security check passed, logged beside its loading scan (30).
  ['1635', TRANSIT],
  // A drone's hop between two stations, taken off (无人机已起飞) and landed (无人机已降落), between the first
  // station's departure and the next one's arrival. Not a flight that can take the parcel abroad.
  ...['1051', '1061'].map((code) => [code, TRANSIT] as const),
  // Under customs clearance, or held there for an inspection (15) before code 14's clearance completed. 612 asks the
  // recipient to wait patiently while it lasts, as 18 does.
  ...['605', '15', '16', '18', '612'].map((code) => [code, { stage: 'customs', status: 'in_transit' } as const] as const),
]);

/** The codes that say a shipment is under customs clearance, at origin or at destination alike. */
export const SF_CUSTOMS_CODES: ReadonlySet<string> = new Set(['605', '15', '16', '18', '612']);
/** The codes of a flight: taken off, at a stopover, or departed from or arrived at a transit place. */
export const SF_FLIGHT_CODES: ReadonlySet<string> = new Set(['105', '115', '116', '10', '11', '1105', '1106']);

// Code 99 carries several notices: one on its way back to the sender, or one
// sent on to another address. Other remarks stay unclassified.
const TURNED_BACK = /^The shipment is being returned\.?$/i;
const NOTICES: readonly (readonly [RegExp, ClassifiedStatus])[] = [
  [TURNED_BACK, EXCEPTION],
  [/^The shipment is being forwarded\.?$/i, TRANSIT],
];

// Codes 77 and 72 are read by their remark: a parcel queuing for space on a flight, slowed by public holidays between two
// centres, or held up by the airline's allocation of space after its flight landed, is on its way. Code 33 can carry the
// same queue for a flight, an hour after the collection.
const FLIGHT_QUEUE = /^The shipment is queuing up for flight resources\b/i;
const FLIGHT_WAITS: readonly RegExp[] = [FLIGHT_QUEUE,
  /^Due to the public holidays, reference transit time of your parcel is expected to be increased\b/i,
  /^Affected by airline allocation resource, the (?:reference )?transit time will be increased\b/i];

// Code 517 is read by its remark: the return the customer asked for, accepted, which SF arranges at its
// current or next hub. Scans may still follow before the parcel turns back. The recipient's request to send
// the parcel on to another address, accepted the same way, keeps it on its way.
const RETURN_ASKED = /^At the customer['’]s request, the shipment return application has been submitted\b/i;
const REQUESTS: readonly (readonly [RegExp, ClassifiedStatus])[] = [
  [RETURN_ASKED, EXCEPTION],
  [/^At the recipient['’]s request, the shipment forwarding application has been submitted\b/i, TRANSIT],
];

// Code 125, in the delivery round, is read by its remark when it says the courier put the parcel in a Hive Box
// (丰巢) locker for the recipient to collect with a pickup code: it waits there, collected or not.
const LOCKER_REMARK = /^The shipment has been delivered to HIVE ?BOX\s*\.?\s*Please pick up your shipment\b/i;
const LOCKER: ClassifiedStatus = { stage: 'ready_for_pickup', status: 'out_for_delivery' };

// Code 657 is read by its remark when it says the parcel was handed over to an SF CVS, a partner store that
// contacts the recipient to deliver it or to have it collected: it waits there, as ParcelsApp's English of the
// same row says ("Please go to the partner pickup point to collect your package").
const CVS_REMARK = /^The shipment has been handed over to SF CVS\b/i;

// Code 658 follows it when the recipient collects the parcel there, at the minute of the signed-off row (80).
const CLAIMED_REMARK = /^The shipment has been claimed successfully\.?$/i;

// Code 33 is read by its remark when it says the parcel went back to SF's warehouse after a delivery that failed, to
// wait for the customer's instructions, or that the receiver could not be reached and SF is trying again: a failed
// attempt, not yet a return. Its queue for a flight is on its way. Its remark that the shipment has been abandoned,
// a week after the collection with no scan between, ends the delivery: an exception.
const UNDELIVERED_HELD = /^The shipment has been returned to SF warehouse due to unsuccessful delivery\b|^The receiver could not be reached\. We're trying to contact the receiver for delivery again\.?$/i;
const ABANDONED = /^The shipment has been abandoned\.?$/i;

/** Codes 8000 and 70 are ambiguous without their reason, 33, 70, 72, 77, 99, 517, 657 and 658 without their remark; do not default them to signed. */
export function sfExpressEventStatus(code: string, reason: string, remark = ''): ClassifiedStatus | undefined {
  if (code === '8000') {
    return REASONS.get(reason);
  }
  if (code === '70') {
    if (FAILED_REMARK.test(remark.trim())) return { stage: 'failed_attempt', status: 'exception' };
    return UNDELIVERED.get(reason) ?? UNDELIVERED_REMARKS.find(([wording]) => wording.test(remark.trim()))?.[1];
  }
  if (code === '99') return NOTICES.find(([wording]) => wording.test(remark.trim()))?.[1];
  if (code === '77' || code === '72') return FLIGHT_WAITS.some((wording) => wording.test(remark.trim())) ? TRANSIT : undefined;
  if (code === '517') return REQUESTS.find(([wording]) => wording.test(remark.trim()))?.[1];
  if (code === '125' && LOCKER_REMARK.test(remark.trim())) return LOCKER;
  if (code === '657') return CVS_REMARK.test(remark.trim()) ? LOCKER : undefined;
  if (code === '658') return CLAIMED_REMARK.test(remark.trim()) ? DELIVERED : undefined;
  if (code === '33') {
    if (UNDELIVERED_HELD.test(remark.trim())) return { stage: 'failed_attempt', status: 'exception' };
    if (ABANDONED.test(remark.trim())) return { stage: 'exception', status: 'exception' };
    return FLIGHT_QUEUE.test(remark.trim()) ? TRANSIT : undefined;
  }
  return CODES.get(code);
}

/** Whether the scans after a scan are the way back to the sender: SF turned the parcel back, or took the customer's request to. */
export function sfExpressReturnStarts(code: string, remark: string): boolean {
  return (code === '99' && TURNED_BACK.test(remark.trim())) || (code === '517' && RETURN_ASKED.test(remark.trim()));
}

/**
 * What the map says about one scan by its operation code, and codes 33, 72, 77, 99, 125, 517, 657 and 658
 * by their remark, which is the scan's wording. Codes 8000 and 70 are read by a reason
 * the provider code does not carry, so the code alone gives them no stage.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? sfExpressEventStatus(code, '', wording)?.stage : undefined),
  gaps: [],
};

export function sfExpressSummaryStatus(state: string, signed: boolean): ClassifiedStatus | undefined {
  const explicit = SUMMARY.get(state);
  return explicit ?? (signed ? DELIVERED : undefined);
}
