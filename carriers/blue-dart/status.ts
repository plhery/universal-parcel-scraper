import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const vocabulary: Record<string, ClassifiedStatus> = {
  // The shipper's pickup booked, then a pickup run to it: the parcel is not with Blue Dart yet.
  'pickup has been registered': { status: 'pending', stage: 'registered' },
  'pickup employee is out to p/u shipment': { status: 'pending', stage: 'registered' },
  'shipment picked up': { status: 'in_transit', stage: 'accepted' },
  'shipment delivered': { status: 'delivered', stage: 'delivered' },
  'shipment out for delivery': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'shipment arrived': { status: 'in_transit', stage: 'in_transit' },
  'shipment arrived at hub': { status: 'in_transit', stage: 'in_transit' },
  'shipment further connected': { status: 'in_transit', stage: 'in_transit' },
  'clubbed canvas bag scan': { status: 'in_transit', stage: 'in_transit' },
  // Between a hub's arrival and its onward connection.
  'paper work inscan': { status: 'in_transit', stage: 'in_transit' },
  // The hub's paperwork done, at the minute of that inscan, before the onward connection.
  'process completed, ready to despatch': { status: 'in_transit', stage: 'in_transit' },
  // At the delivery office after its cut-off, before the next day's round.
  'delivery scheduled for next working day': { status: 'in_transit', stage: 'in_transit' },
  // The same office with a time agreed with the receiver.
  'delivery scheduled through appointment': { status: 'in_transit', stage: 'in_transit' },
  'delivery on next business day': { status: 'in_transit', stage: 'in_transit' },
  'delivery delayed': { status: 'in_transit', stage: 'in_transit' },
  'delay caused beyond control': { status: 'in_transit', stage: 'in_transit' },
  // A delay in Blue Dart's network: the shipment is late, and moves on.
  'network issues': { status: 'in_transit', stage: 'in_transit' },
  'network issue, will impact delivery': { status: 'in_transit', stage: 'in_transit' },
  'network delay, will impact timely delivery': { status: 'in_transit', stage: 'in_transit' },
  'network delay, will impact delivery': { status: 'in_transit', stage: 'in_transit' },
  // The address's postal code is wrong: the shipment goes on to the right one under the same number.
  'wrong pincode, will impact delivery': { status: 'exception', stage: 'exception' },
  'shipment redirected on same awb': { status: 'in_transit', stage: 'in_transit' },
  // The sender put the pickup off, day after day here before it was made.
  'pickup cancelled by customer': { status: 'exception', stage: 'exception' },
  // The pickup moved to the next business day, part of the lot handed over: the parcel is not with Blue Dart yet.
  'p/u on next business day, partial pickup handover': { status: 'pending', stage: 'registered' },
  // A shipment held for its receiver to call Blue Dart: the scan asks for it.
  'contact customer service': { status: 'exception', stage: 'exception' },
  'cnee refused id/otp not shared-incorrect': { status: 'exception', stage: 'failed_attempt' },
  // The receiver refusing the shipment at the door, which Blue Dart confirms with a code the receiver gives: the
  // round fails, and another round or the return follows.
  'refusal confirmation code verified': { status: 'exception', stage: 'failed_attempt' },
  'consignee not available': { status: 'exception', stage: 'failed_attempt' },
  'consignee refused to accept': { status: 'exception', stage: 'failed_attempt' },
  'delivery attempted-premises closed': { status: 'exception', stage: 'failed_attempt' },
  'office closed; unable to deliver': { status: 'exception', stage: 'failed_attempt' },
  // A round that ended for want of the receiver's department or extension; the next one leaves the day after.
  'need department name/extention number': { status: 'exception', stage: 'failed_attempt' },
  // Rounds that ended without the money due on delivery, or with the order refused and the receiver's code not given:
  // each closes a round minutes after it left. The page writes its dash as a question mark.
  'necessary charges pending from consignee': { status: 'exception', stage: 'failed_attempt' },
  'order cancelled by consignee ? otp not shared': { status: 'exception', stage: 'failed_attempt' },
  // Once a day while the parcel waits at the delivery office, here for a week after a refusal: no round of its own.
  'undelivered shipment held at location': { status: 'exception', stage: 'exception' },
  // The shipper asks for the return, here after a week of pickups put off.
  'shipper instructed to rto the shipment': { status: 'exception', stage: 'exception' },
  // The return decided: the shipment goes back under a new waybill.
  "returned to origin at shipper's request": { status: 'exception', stage: 'exception' },
  'shipment returned back to shipper': { status: 'exception', stage: 'returned' },
};

export function classifyBlueDartStatus(wording: string): ClassifiedStatus | undefined {
  return vocabulary[wording.toLowerCase()];
}

/** Whether a shipment's status says it goes back to its shipper, under the new waybill the page names. */
export function isBlueDartReturn(wording: string): boolean {
  return /^returned to origin\b/i.test(wording);
}

/** A scan's stage under the waybill that takes the shipment back: its way is the return under way, its delivery the return. */
export function stageOnTheWayBack(wording: string): Stage | undefined {
  const stage = classifyBlueDartStatus(wording)?.stage;
  return stage && (stage === 'registered' ? 'exception' : returnLegStage(stage));
}

/** What the map says about one scan: its wording, as the parser reads it. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => classifyBlueDartStatus(wording)?.stage, gaps: [] };
