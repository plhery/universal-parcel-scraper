import type { ClassifiedStatus } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** The end of a wait at a pick-up point, before the item goes back. */
export const NOT_COLLECTED = 'The item is not collected by the addressee';

/** The post abroad sent the item back to Landmark Global, bpost's cross-border network, for the reason that follows. */
const SENT_BACK = 'Returned to Landmark Global (bpost)';

/** Whether a scan starts the way back of an item sent abroad. */
export function isReturnedToLandmark(description: string): boolean {
  return description.startsWith(SENT_BACK);
}

/** Whether a scan says nobody fetched the item from its pick-up point. */
export function isUncollected(description: string): boolean {
  return description === NOT_COLLECTED || (isReturnedToLandmark(description) && /\bitem unclaimed by addressee$/.test(description));
}

/** The import charges bpost asks the addressee to pay before it brings the item. */
export const PAYMENT_REQUIRED = 'Payment required';

const WORDINGS: Record<string, ClassifiedStatus> = {
  'Item delivered': { status: 'delivered', stage: 'delivered' },
  'Item delivered in mailbox': { status: 'delivered', stage: 'delivered' },
  // Left at the safe place the recipient chose.
  'Item delivered at safeplace': { status: 'delivered', stage: 'delivered' },
  'Your parcel was delivered at a safe place. You can find all delivery details in your mailbox.': { status: 'delivered', stage: 'delivered' },
  // Left with a neighbour, whose name and address the notice in the mailbox gives.
  'Your parcel was delivered at one of your neighbours. You can find all delivery details in your mailbox.': { status: 'delivered', stage: 'delivered' },
  'Item available at Pick-up point': { status: 'in_transit', stage: 'ready_for_pickup' },
  // On its way to a locker, then waiting in it, with the brand the parser puts in place of
  // bpost's placeholder.
  "Item on it's way to Parcel Locker": { status: 'in_transit', stage: 'in_transit' },
  "Item on it's way to bbox locker": { status: 'in_transit', stage: 'in_transit' },
  "Item on it's way to parcel locker": { status: 'in_transit', stage: 'in_transit' },
  'Item available at the Parcel Locker': { status: 'in_transit', stage: 'ready_for_pickup' },
  'Item available at the bbox locker': { status: 'in_transit', stage: 'ready_for_pickup' },
  'Item available at the parcel locker': { status: 'in_transit', stage: 'ready_for_pickup' },
  // The locker is out of order: the item goes to a pick-up point the next working day instead.
  'bbox locker defect : delivery next working day to a Pick-up point': { status: 'in_transit', stage: 'in_transit' },
  'Parcel Locker defect : delivery next working day to a Pick-up point': { status: 'in_transit', stage: 'in_transit' },
  'parcel locker defect : delivery next working day to a Pick-up point': { status: 'in_transit', stage: 'in_transit' },
  // The courier could not leave the item in the locker the recipient chose and takes it to a
  // pick-up point instead, where it waits: nothing is asked of the recipient.
  "Delivery impossible in chosen bbox locker - On it's way to another Pick-up point": { status: 'in_transit', stage: 'in_transit' },
  "Delivery impossible in chosen Parcel Locker - On it's way to another Pick-up point": { status: 'in_transit', stage: 'in_transit' },
  "Delivery impossible in chosen parcel locker - On it's way to another Pick-up point": { status: 'in_transit', stage: 'in_transit' },
  "The postman's delivery round for your item has started": { status: 'out_for_delivery', stage: 'out_for_delivery' },
  // The round stopped before it reached the item, then a new delivery day set: a delay on
  // bpost's side, not an attempt at the door. The item waits for the next round.
  'Delivery interrupted due to unforeseen circumstances': { status: 'exception', stage: 'exception' },
  'New delivery scheduled': { status: 'in_transit', stage: 'in_transit' },
  // A delivery abroad that did not happen, as bpost words the partner's attempt: CTT's own
  // "delivery not achieved" comes at the same minute, then the item waits at a pick-up point.
  'Out for delivery - delivery not possible': { status: 'exception', stage: 'failed_attempt' },
  'Shipment presented without success. Addressee is informed.': { status: 'exception', stage: 'failed_attempt' },
  // The postman found neither the addressee nor a neighbour to take the item during the round: it
  // goes to a pick-up point next.
  'Neighbour not at home': { status: 'exception', stage: 'failed_attempt' },
  // The wait at a pick-up point is over: the item goes back to its sender next.
  [NOT_COLLECTED]: { status: 'exception', stage: 'exception' },
  // The item stays at the distribution center, off every delivery round, until the information
  // it lacks is found: a hold the recipient should see, not a step in transit.
  "Item arrived at the distribution center - Item can't be assigned to a delivery round - missing information": { status: 'exception', stage: 'exception' },
  // The sorting center's machines cannot sort the item on the address it carries: it waits for the address to be
  // worked out by hand, a problem until a later sort scan.
  "Item arrived at the sorting center - Item can't be sorted - missing / wrong information": { status: 'exception', stage: 'exception' },
  // The post abroad could not deliver to the address it was given: the item goes back next.
  'Irregularity item : problem address': { status: 'exception', stage: 'exception' },
  'Your shipment has arrived at the postal operator of the country of destination and will be delivered in the coming days': { status: 'in_transit', stage: 'in_transit' },
  // A round that found nobody home, with another one to follow.
  'New delivery foreseen : delivery was impossible - addressee absent': { status: 'exception', stage: 'failed_attempt' },
  'Your item has been sorted': { status: 'in_transit', stage: 'in_transit' },
  // The sorting machine putting the item aside without saying why, minutes before the same center sorts it.
  'Not sorted, reason unknown': { status: 'in_transit', stage: 'in_transit' },
  // A return label's parcel sorted on its way to the shop that issued the label, which bpost
  // calls the sender: the label's own trip, not a parcel sent back.
  'The return item has been sorted and will be made available for the sender': { status: 'in_transit', stage: 'in_transit' },
  'Item is ready for transport': { status: 'in_transit', stage: 'in_transit' },
  'Shipment ready for transport': { status: 'in_transit', stage: 'in_transit' },
  'Departure to country of destination': { status: 'in_transit', stage: 'in_transit' },
  'Arrival at international depot': { status: 'in_transit', stage: 'in_transit' },
  // Mail from abroad waits for customs at the international depot, which clears it
  // without charges before it leaves for the national network, or holds it until the addressee pays them.
  'Awaiting presentation to Customs': { status: 'in_transit', stage: 'customs' },
  'No extra costs': { status: 'in_transit', stage: 'in_transit' },
  [PAYMENT_REQUIRED]: { status: 'in_transit', stage: 'customs' },
  // The clearance at the export and at the import, and the destination post's hold until the addressee answers.
  'Customs cleared : authorized': { status: 'in_transit', stage: 'in_transit' },
  'Item presented to customs for control': { status: 'in_transit', stage: 'customs' },
  'Retained at customs : awaiting information from addressee': { status: 'in_transit', stage: 'customs' },
  'Departure to distribution network': { status: 'in_transit', stage: 'in_transit' },
  'Parcel is handled': { status: 'in_transit', stage: 'in_transit' },
  'Arrival at facilities': { status: 'in_transit', stage: 'in_transit' },
  'Item has passed a checkpoint': { status: 'in_transit', stage: 'in_transit' },
  'Landmark Global (bpost) has received the item': { status: 'in_transit', stage: 'accepted' },
  // The sender's drop-off, then bpost's acceptance of it a day later.
  'Drop off item by the customer': { status: 'in_transit', stage: 'accepted' },
  'Item accepted after deposit by sender': { status: 'in_transit', stage: 'accepted' },
  // A post office clerk keying the item in at the counter: the sender's drop-off there, before its sorting.
  'Item information registered manually at the counter': { status: 'in_transit', stage: 'accepted' },
  'Confirmation of preparation of the shipment received': { status: 'pending', stage: 'registered' },
  'Item is announced / Landmark Global (bpost) received the information': { status: 'pending', stage: 'registered' },
};

export function classifyBpostStatus(description: string): ClassifiedStatus | undefined {
  if (isReturnedToLandmark(description)) return { status: 'exception', stage: 'exception' };
  return Object.hasOwn(WORDINGS, description) ? WORDINGS[description] : undefined;
}

const STAGE_BY_WORDING = new Map(Object.entries(WORDINGS).map(([wording, { stage }]) => [normalizeStatusWording(wording), stage]));

/**
 * What the map says about one scan by its English wording, the only key a scan has. Wording
 * that still holds bpost's locker placeholder reads as the parser reads a locker of unknown brand.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    if (code) return undefined;
    return wording.startsWith(normalizeStatusWording(SENT_BACK)) ? 'exception' : STAGE_BY_WORDING.get(wording.replaceAll('{{bboxrebrand}}', 'parcel locker'));
  },
  gaps: [],
};
