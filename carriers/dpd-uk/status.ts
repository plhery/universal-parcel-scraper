import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import type { Stage } from '../../generated/catalog.js';
import { classifyWording } from '../../core/status/index.js';
import { dpdUkWording, isDpdUkNotice, withoutNames } from './wording.js';

// DPD UK's own wording, and its partners' on parcels they deliver abroad.
// Delivery notices and safe-place instructions stay without a stage.
const VERIFIED_WORDING: Readonly<Record<string, Stage>> = {
  'your parcel has been delivered': 'delivered',
  'the parcel has been delivered': 'delivered',
  'your parcel is waiting for you at home (left in safe place)': 'delivered',
  'your parcel will be with you today': 'out_for_delivery',
  'the parcel is on the vehicle for delivery': 'out_for_delivery',
  'your parcel is at our depot': 'in_transit',
  'your parcel has arrived at our depot': 'in_transit',
  'your parcel is at our depot ready for delivery': 'in_transit',
  "your parcel has left our sortation facility and is on it's onwards journey": 'in_transit',
  "there's a delay with your parcel at our sortation facility": 'in_transit',
  "there's a delay with your parcel": 'in_transit',
  'the parcel has arrived at the delivery depot': 'in_transit',
  'the parcel is in transit to its final destination': 'in_transit',
  // The summary alone, while the history holds no scan after the order record.
  'in transit': 'in_transit',
  'the parcel is undergoing customs clearance': 'customs',
  'duties and taxes paid': 'customs',
  // Held until the receiver gives a tax ID or pays the duty.
  'the parcel is currently being held in customs awaiting tax id or duty payment from the receiver': 'customs',
  'the parcel has now cleared customs': 'in_transit',
  "we have your parcel and it's on its way to our depot": 'in_transit',
  "we have your parcel and it's on its way to you": 'in_transit',
  // The headline of that scan.
  "great news, we have your parcel and it's on its way to you": 'in_transit',
  "we have your parcel and it's on its way": 'in_transit',
  'your parcel has arrived at our airport facility in the uk for processing': 'in_transit',
  // A return under way, or being prepared at the depot: the sender does not have the parcel yet.
  "we have your parcel and it's on its way back to the sender": 'exception',
  "we're preparing to return your parcel to the sender": 'exception',
  'return to consignor has been requested': 'exception',
  // It names the sender's account (`dpdUkWording`).
  'your parcel is on its way back to the sender': 'exception',
  // The summary of a round, with the driver, the shop and the hour left out.
  'your order will be delivered today by your dpd driver': 'out_for_delivery',
  'we have x-rayed your parcel as part of our normal security procedures': 'in_transit',
  "we've received your order details, but have not yet received your parcel": 'registered',
  "we've received your order details, and we're expecting your parcel shortly": 'registered',
  'your parcel has been dropped off at a dpd pickup shop': 'accepted',
  'your parcel is on its way to your dpd pickup shop': 'in_transit',
  'your parcel is ready for you to collect at your dpd pickup shop': 'ready_for_pickup',
  'your parcel is at your dpd pickup shop': 'ready_for_pickup',
  'your parcel has been collected from your dpd pickup shop': 'delivered',
  // The Pickup shop the recipient chose could not take the parcel: the delivery is tried again, at home or another shop.
  'we were unable to deliver your parcel to your dpd pickup shop': 'failed_attempt',
  // A partner's Pickup point abroad, as DPD France's: the parcel at the shop and ready there, and the messages saying so.
  'the parcel has been received at the local pickup point': 'ready_for_pickup',
  'the parcel is ready to be collected from the local pickup point': 'ready_for_pickup',
  'we have sent an sms to confirm the parcel is ready to be collected': 'ready_for_pickup',
  'we have sent an email to confirm the parcel is ready to be collected': 'ready_for_pickup',
  // A partner's round that could not deliver; the parcel goes out again once the address is settled.
  'we were unable to deliver the parcel as there was a query with the address': 'failed_attempt',
};

// A partner's collection: the recipient's from its Pickup point once the parcel was ready there. Its words alone name
// no one, so elsewhere it keeps no stage.
export const COLLECTED = 'the parcel has been collected';

// A round that missed the recipient, with the day of the next one or an invitation to choose it.
const MISSED = /^we missed you\. your driver won't be back today but (?:we'll be back [a-z]{3} \d{1,2} [a-z]+ with your parcel|you can still rearrange your delivery)$/;

/**
 * A scan's or the current summary's stage. The summary appends the time of its scan, and the
 * round's notice the hour it gives for the delivery.
 */
export function classifyDpdUkWording(description: string) {
  const named = withoutNames(description);
  const wording = dpdUkWording(named);
  // A sender's cancellation goes on to name the sender to contact.
  const stage = Object.hasOwn(VERIFIED_WORDING, wording) ? VERIFIED_WORDING[wording]
    : /^your delivery has been cancelled\b/.test(wording) ? 'exception' : MISSED.test(wording) ? 'failed_attempt' : undefined;
  if (stage) return { stage, source: 'carrier_map' };
  // A delivery notice moves nothing, whatever the shared rules read in it, such as a delay.
  return isDpdUkNotice(named) ? { stage: 'in_transit' as Stage, source: 'none' } : classifyWording(named);
}

/**
 * What the map says about one scan: DPD UK's scans carry no code, so their wording stages them
 * as the parser reads it, DPD UK's own wording first, then the shared rules. Wording neither
 * knows stays open, and so do the delivery notices.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => {
    const classified = classifyDpdUkWording(wording);
    return classified.source === 'none' ? undefined : classified.stage;
  },
  gaps: [],
  gapNote: (_code, wording) => (isDpdUkNotice(wording)
    ? 'A delivery notice, not a movement: the parcel keeps the stage it had.'
    : dpdUkWording(wording) === COLLECTED
      ? "A partner's collection: the recipient's, a delivery, once its Pickup point had the parcel ready, as the history shows."
      : undefined),
};
