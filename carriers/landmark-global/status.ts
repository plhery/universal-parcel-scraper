import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// The pallet a parcel joins names its crossing and number: "Grouped when pallet scanned to crossing (DDU #1234)",
// "(SLC INTERPOST #1)", a crossing named by a word and its duty terms or a zone of a letter and a digit,
// "(EXAMPLE DDP #77)", "(EXAMPLE Z1 #8)", or by the post that takes it over, "(CANADA POST #20)". The map holds them
// as "(… #…)".
const PALLET = 'Grouped when pallet scanned to crossing (… #…)';
const PALLET_NUMBER = /^(grouped when pallet scanned to crossing \()(?:[a-z]{3}(?: interpost)?|[a-z]{3,12} (?:dd[pu]|[a-z]\d|post))( #)\d{1,10}(\))$/i;
const palletKey = (wording: string): string => wording.replace(PALLET_NUMBER, '$1…$2…$3');

/** A partner's own delivery scan, kept in its words. */
export const PARTNER_DELIVERY = 'Parcel delivered';

const WORDINGS = new Map<string, ClassifiedStatus>([
  ['Delivered', { status: 'delivered', stage: 'delivered' }],
  ['Delivered - Delivery / deposit with non-recurring authority', { status: 'delivered', stage: 'delivered' }],
  ['Delivered to your community mailbox, parcel locker or apt./condo mailbox', { status: 'delivered', stage: 'delivered' }],
  // The delivery in a partner's words, which the history keeps.
  [PARTNER_DELIVERY, { status: 'delivered', stage: 'delivered' }],
  // The delivery round, in Landmark's words and its partners' ("Out for delivery" beside Landmark's "Out for Delivery"),
  // and the partner's first round, which the shared rules read as a failed attempt for its "Delivery Attempt": the
  // failure, when there is one, is a later row. The partner's courier also writes its round as "In course of delivery
  // by distributor", hours after taking the parcel at its branch.
  ...['Onboard for delivery', 'Item out for delivery', 'Item in delivery', 'Out for Delivery', 'Out for delivery', 'Out for delivery - First Delivery Attempt',
    'In course of delivery by distributor']
    .map(wording => [wording, { status: 'out_for_delivery', stage: 'out_for_delivery' }] as [string, ClassifiedStatus]),
  ['Shipment Data Uploaded', { status: 'pending', stage: 'registered' }],
  // The data alone, at the minute of the upload, which the shared rules read as transit for its "arrived".
  ['Data upload, shipments not yet arrived at HUB', { status: 'pending', stage: 'registered' }],
  // The warehouse packing the order after the data upload, before Landmark processes the parcel: nothing has moved yet.
  ...['Order being packaged by warehouse', 'Finished packaging this order. Prepared to ship.']
    .map(wording => [wording, { status: 'pending', stage: 'registered' }] as [string, ClassifiedStatus]),
  ['Item arrival at collection point for pick-up', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['Transmitted customs information', { status: 'in_transit', stage: 'customs' }],
  // The destination post presenting the item to its customs after the arrival from abroad, and the item waiting for
  // that, at the minutes of the post's own rows saying the same.
  ...['Item presented at the Customs', 'Awaiting presentation to Customs']
    .map(wording => [wording, { status: 'in_transit', stage: 'customs' }] as [string, ClassifiedStatus]),
  ...['Customs cleared', 'Item processed at facility', 'Item processed', 'Received in destination country',
    'Crossing border and in transit to carrier hub', 'Scanned at Landmark crossdock facility', 'Processed',
    'Shipment received at originating postal facility', 'Departure to country of destination', 'Shipment has arrived at depot',
    'Received at international processing center', 'Incoming scan at facility', 'Outgoing scan at facility', 'Arrival Scan',
    // A city hub's arrival scan, the two words run together.
    'Arrivalscan at City Hub',
    'Shipment has departed from airport',
    'Shipment has departed from depot',
    // A delivery partner's hub after Landmark's export, not the parcel's acceptance.
    'Parcel received at HUB', 'Received at Hermes hub',
    // Evri's depot handing the parcel to its courier, who confirms receipt before delivering, and a German partner's
    // depot doing the same in its own spelling, at the minute of its "Out for Delivery".
    'Out For Delivery To Courier', 'Parcel forwared to Deliverer',
    // The hand-over to the destination's postal operator for the last mile, which the shared rules read as a delivery,
    // and Landmark's own notice of it, whose delivery "in the coming days" is still to come.
    'Item deposited to local postal operator',
    'Your shipment has arrived at the postal operator of the country of destination and will be delivered in the coming days.',
    // A carrier's facility, seen after Landmark's processing, and a facility's arrival in bpost's words, between the
    // depot's departure and the outgoing scan.
    'Package scanned at carrier facility', 'Arrival at facilities',
    // The delivering partner's hub sorting the parcel and notifying the recipient, beside its sorting centre's own scan.
    'Sorted with notification',
    // The parcel put on a pallet for the crossing to the destination country, before the export.
    PALLET,
    // The export from the sending country's office of exchange, after the crossing.
    'Departure from office of exchange',
    // The arrival in the destination country from the crossing, beside the destination post's own row.
    'Arrival from abroad',
    // The destination post's sorting centre in the two minutes after that arrival: the item sorted, and its departure
    // to the delivery network.
    'Item sorted at sorting center', 'Departure to distribution network',
    // Landmark's facility, or a partner's, grouping the parcel after its processing, then the partner's hub and depot
    // before its round.
    'Grouped at Landmark facility', 'Grouped at partner facility', 'Arrived last mile HUB', 'Arrived at Final Depot',
    // The parcel sent on to the delivery facility nearest the recipient, and that facility receiving it.
    'Redirected to Local Delivery Facility', 'Received at Local Delivery Facility',
    // A national hub receiving the parcel days after Landmark's crossdock: a hand-over on the way, which the shared rules
    // read as an acceptance.
    'Received at national hub',
    // The partner's branch receiving the parcel after that hub, and its courier taking the parcel there before the round.
    'Arrived at branch', 'Received by distributor',
    // The delivering partner collecting the parcel after Landmark grouped it, and its facility receiving it at the same
    // minute: a hand-over on the way, which the shared rules read as an acceptance.
    'Package has been picked up by the service provider.',
    'Package is in transit and has been received at a carrier location.',
    // That partner's departure, and its depot before the round.
    'Package has departed from a particular location in carrier network.', 'Parcel received at the depot',
    // The hand-over to the international gateway that carries the parcel abroad.
    'Tendered to International Gateway.'].map(wording => [wording, { status: 'in_transit', stage: 'in_transit' }] as [string, ClassifiedStatus]),
]);

export function landmarkStatus(wording: string): ClassifiedStatus | undefined { return WORDINGS.get(palletKey(wording)); }

// The destination post holding the item at its inward office of exchange, UPU's EDA, with the reason relayed after it:
// "Item held at inward office of exchange: …". A hold, not a movement, as the post's own row of it is.
const HOLD = /^item held at inward office of exchange(?::|$)/i;
const HOLD_NOTE = "A hold at the destination post's inward office of exchange, not a movement: it keeps the stage of the scan before it.";

/** Whether a scan is the destination post's hold, which keeps the stage of the scan before it. */
export const isLandmarkHold = (wording: string): boolean => HOLD.test(wording.trim());

// The delivering partner's notice to the recipient by email or text message, such as "Delivery started notification :
// email" hours before its courier takes the parcel at the branch. A notice, not a movement.
const NOTICE = /^[a-z][a-z ]{2,60} notification ?: ?(?:e-?mail|sms)$/i;
const NOTICE_NOTE = "The delivering partner's notice to the recipient by email or text message, not a movement: it keeps the stage of the "
  + 'scan before it.';

/** Whether a scan keeps the stage of the scan before it: the destination post's hold, or a partner's notice to the recipient. */
export const keepsLandmarkStage = (wording: string): boolean => isLandmarkHold(wording) || NOTICE.test(wording.trim());

/** Each label's stage by its normalized wording, left out where two labels fold together with different stages. */
const STAGE_BY_WORDING = new Map<string, Stage | undefined>();
for (const [label, { stage }] of WORDINGS) {
  const wording = normalizeStatusWording(label);
  STAGE_BY_WORDING.set(wording, STAGE_BY_WORDING.has(wording) && STAGE_BY_WORDING.get(wording) !== stage ? undefined : stage);
}

/** What the map says about one scan: Landmark's own label, as the parser reads it; a delivery is stored as "Delivered". */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => STAGE_BY_WORDING.get(palletKey(wording)), gaps: [],
  gapNote: (_code, wording) => (isLandmarkHold(wording) ? HOLD_NOTE : NOTICE.test(wording.trim()) ? NOTICE_NOTE : undefined) };
