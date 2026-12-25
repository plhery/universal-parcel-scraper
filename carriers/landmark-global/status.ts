import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// The pallet a parcel joins names its crossing and number: "Grouped when pallet scanned to crossing (DDU #1234)",
// "(SLC INTERPOST #1)", "(CANADA POST #20)", "(EXAMPLE Z5 COD(A) #6)". The crossing is any name, its duty terms, a zone
// or the post that takes it over; the words before it give the stage. The map holds them as "(… #…)".
const PALLET = 'Grouped when pallet scanned to crossing (… #…)';
const PALLET_NUMBER = /^(grouped when pallet scanned to crossing \()[a-z][a-z\d .&/-]{1,40}(?:\([a-z\d]{1,3}\))?( #)\d{1,10}(\))$/i;
// Landmark's European depot names the pallet by the client, the day and a count instead: "(CLI1240_1118_00039)".
const PALLET_LABEL = 'Grouped when pallet scanned to crossing (…)';
const PALLET_LABEL_NAME = /^(grouped when pallet scanned to crossing \()[a-z]{2,6}\d{1,8}(?:_\d{1,8}){1,3}(\))$/i;
const palletKey = (wording: string): string => wording.replace(PALLET_NUMBER, '$1…$2…$3').replace(PALLET_LABEL_NAME, '$1…$2');
// The row as it is shown: the pallet's name is Landmark's own.
const PALLET_SHOWN = 'Grouped when pallet scanned to crossing';

/** A scan's words without the pallet they name. */
export const shownLandmarkWording = (wording: string): string => palletKey(wording) === wording ? wording : PALLET_SHOWN;

/** A partner's own delivery scan, kept in its words. */
export const PARTNER_DELIVERY = 'Parcel delivered';

const WORDINGS = new Map<string, ClassifiedStatus>([
  ['Delivered', { status: 'delivered', stage: 'delivered' }],
  ['Item delivered', { status: 'delivered', stage: 'delivered' }],
  ['Delivered - Delivery / deposit with non-recurring authority', { status: 'delivered', stage: 'delivered' }],
  ['Delivered to your community mailbox, parcel locker or apt./condo mailbox', { status: 'delivered', stage: 'delivered' }],
  // The delivery in a partner's words, which the history keeps.
  [PARTNER_DELIVERY, { status: 'delivered', stage: 'delivered' }],
  ['Package has been delivered.', { status: 'delivered', stage: 'delivered' }],
  // SpeedX's delivery in Landmark's words, at the second of SpeedX's own.
  ['Item Successfully Delivered', { status: 'delivered', stage: 'delivered' }],
  // The delivery round, in Landmark's words and its partners' ("Out for delivery" beside Landmark's "Out for Delivery"),
  // and the partner's first round, which the shared rules read as a failed attempt for its "Delivery Attempt": the
  // failure, when there is one, is a later row. The partner's courier also writes its round as "In course of delivery
  // by distributor", hours after taking the parcel at its branch.
  ...['Onboard for delivery', 'Item out for delivery', 'Item in delivery', 'Out for Delivery', 'Out for delivery', 'Out for delivery - First Delivery Attempt',
    'In course of delivery by distributor', 'Package is out for delivery.', 'Item Out For Delivery']
    .map(wording => [wording, { status: 'out_for_delivery', stage: 'out_for_delivery' }] as [string, ClassifiedStatus]),
  ['Shipment Data Uploaded', { status: 'pending', stage: 'registered' }],
  // The data alone, at the minute of the upload, which the shared rules read as transit for its "arrived".
  ['Data upload, shipments not yet arrived at HUB', { status: 'pending', stage: 'registered' }],
  // The warehouse packing the order after the data upload, before Landmark processes the parcel: nothing has moved yet.
  ...['Order being packaged by warehouse', 'Finished packaging this order. Prepared to ship.']
    .map(wording => [wording, { status: 'pending', stage: 'registered' }] as [string, ClassifiedStatus]),
  // The parcel waiting at the partner's point or, in Canada Post's words, at its post office, with the last notice there.
  ...['Item arrival at collection point for pick-up', 'Item available for pickup at Post Office',
    'Final Notice; Item will be returned to sender if not collected within 10 days']
    .map(wording => [wording, { status: 'out_for_delivery', stage: 'ready_for_pickup' }] as [string, ClassifiedStatus]),
  // The destination post's rounds that did not deliver the item.
  ...['Not Delivered - Addressee not present- Message left', 'Not Delivered - Later delivery possible on request of addressee',
    'Item not delivered - Incorrect/ illegible/ incomplete address',
    "Was out for delivery attempt - Addressee not at address indicated - Addressee's office closed"]
    .map(wording => [wording, { status: 'exception', stage: 'failed_attempt' }] as [string, ClassifiedStatus]),
  // The destination post found the item damaged and waits for the sender's answer.
  ['Item held - Damaged - Sender contacted - Awaiting reply', { status: 'exception', stage: 'exception' }],
  // The addressee refused the item, which goes back to its sender from there.
  ['Returned to sender - Item refused by addressee', { status: 'exception', stage: 'exception' }],
  ['The item was successfully returned to the sender.', { status: 'exception', stage: 'returned' }],
  // Landmark's own facility for returns has the parcel, not its sender yet.
  ...['Return received at handling facility', 'Return Received']
    .map(wording => [wording, { status: 'exception', stage: 'exception' }] as [string, ClassifiedStatus]),
  // The parcel's data sent on to the carrier, and the order's goods set aside for it.
  ...['Shipment information transmitted to carrier', 'Shipment inventory allocated']
    .map(wording => [wording, { status: 'pending', stage: 'registered' }] as [string, ClassifiedStatus]),
  // A destination post's copy of the posting, at the minute Landmark processes the parcel.
  ['Posting/Collection', { status: 'in_transit', stage: 'accepted' }],
  ['Transmitted customs information', { status: 'in_transit', stage: 'customs' }],
  // The destination post presenting the item to its customs after the arrival from abroad, and the item waiting for
  // that, at the minutes of the post's own rows saying the same.
  // The post's customs keeping it, and the parcel cleared but waiting for its charges to be paid, at customs or at the
  // office that will deliver it.
  ...['Item presented at the Customs', 'Awaiting presentation to Customs', 'Held by Customs - Unspecified reason',
    'Held for inspection by the customs authority',
    'Customs cleared : awaiting payment', 'Retained at distribution office : awaiting payment - addressee contacted']
    .map(wording => [wording, { status: 'in_transit', stage: 'customs' }] as [string, ClassifiedStatus]),
  ...['Customs cleared', 'Item processed at facility', 'Item processed', 'Received in destination country',
    'Crossing border and in transit to carrier hub', 'Crossing Border', 'Crossing Received', 'Item scanned for crossing', 'Item re-directed to new address',
    'Scanned at Landmark crossdock facility', 'Processed',
    'Shipment received at originating postal facility', 'Departure to country of destination', 'Shipment has arrived at depot',
    'Received at international processing center', 'Incoming scan at facility', 'Outgoing scan at facility', 'Arrival Scan',
    // A city hub's arrival scan, the two words run together.
    'Arrivalscan at City Hub',
    'Shipment has departed from airport',
    'Shipment has departed from depot',
    // A delivery partner's hub after Landmark's export, not the parcel's acceptance.
    'Parcel received at HUB', 'Received at Hermes hub',
    // Evri's hub and depots passing the parcel on, its courier receiving it, and a parcel sorted to the wrong courier.
    'Hub Trailer Via Sorter', 'Processed at Depot', 'Inbound receipt at Sub Depot', 'Courier Received', 'Missort to Incorrect Courier',
    // Evri's depot keeping the parcel, redirected to a shop or a locker, until its time there is over.
    'Delayed at Depot', 'Divert to Parcel Shop OR Locker - processed in UP', 'In Depot - Expired',
    // A delivery partner's branch passing the parcel on, and the recipient's wish to have it at a service point.
    'Shipped from branch', 'Intervention: request delivery to Servicepoint',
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
    PALLET, PALLET_LABEL, PALLET_SHOWN,
    // The export hub in a destination post's copy, at the minute of the posting.
    'Arrival at export hub',
    // The export from the sending country's office of exchange, after the crossing.
    'Departure from office of exchange',
    // The arrival in the destination country from the crossing, beside the destination post's own row.
    'Arrival from abroad',
    // The parcel on its way from the failed round to the post office that will hold it, and the office that delivers it.
    'Item in transit to Post Office', 'Arrival distribution office',
    // The destination post's own row of the clearance.
    'Customs cleared : authorized', 'Customs cleared : no taxes or duties to be paid', 'Item returned from import customs',
    // The destination post's sorting centre in the two minutes after that arrival: the item sorted, and its departure
    // to the delivery network.
    'Item sorted at sorting center', 'Item has been sorted', 'Departure to distribution network',
    // The post's centre for the region, between the delivering office's arrival scan and the delivery the day after.
    'Item put in regional distribution center',
    // The delivering office's sorting for its rounds, before the delivery.
    'Distribution',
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
    // SpeedX's scans in Landmark's words, each at the second of SpeedX's own: its origin facility, its departure to the
    // next one, a facility on the way, and its delivering facility's arrival and processing.
    'Arrival at Hub', 'Last mile enroute', 'Processing at Transit Facility', 'Arrival at Designated Facility', 'Parcel processed by carrier',
    // The hand-over to the international gateway that carries the parcel abroad.
    'Tendered to International Gateway.'].map(wording => [wording, { status: 'in_transit', stage: 'in_transit' }] as [string, ClassifiedStatus]),
]);

export function landmarkStatus(wording: string): ClassifiedStatus | undefined { return WORDINGS.get(palletKey(wording)); }

// The destination post holding the item at its inward office of exchange, UPU's EDA, with the reason relayed after it:
// "Item held at inward office of exchange: …". A hold, not a movement, as the post's own row of it is. So is the reason
// alone, "Force Majeure", which a post writes minutes after its delivering office received the parcel.
const HOLD = /^(?:item held at inward office of exchange(?::|$)|force majeure$)/i;
const HOLD_NOTE = "A hold by the destination post, at its inward office of exchange or for force majeure, not a movement: it keeps the "
  + 'stage of the scan before it.';

/** Whether a scan is the destination post's hold, which keeps the stage of the scan before it. */
export const isLandmarkHold = (wording: string): boolean => HOLD.test(wording.trim());

// The delivering partner's notice to the recipient by email or text message, such as "Delivery started notification :
// email" hours before its courier takes the parcel at the branch, and Evri's label printed again or its record of the
// recipient's locker, days before the parcel reaches it. A notice, not a movement.
const NOTICE = /^(?:[a-z][a-z ]{2,60} notification ?: ?(?:e-?mail|sms)|label reprint|locker diversion - delivery)$/i;
const NOTICE_NOTE = "The delivering partner's notice to the recipient by email or text message, or its new label, not a movement: it keeps the stage of the "
  + 'scan before it.';

/** Whether a scan keeps the stage of the scan before it: the destination post's hold, or a partner's notice to the recipient. */
export const keepsLandmarkStage = (wording: string): boolean => isLandmarkHold(wording) || NOTICE.test(wording.trim());

/** Each label's stage by its normalized wording, left out where two labels fold together with different stages. */
const STAGE_BY_WORDING = new Map<string, Stage | undefined>();
for (const [label, { stage }] of WORDINGS) {
  const wording = normalizeStatusWording(label);
  STAGE_BY_WORDING.set(wording, STAGE_BY_WORDING.has(wording) && STAGE_BY_WORDING.get(wording) !== stage ? undefined : stage);
}

/** What the map says about one scan: Landmark's own label, as the parser reads it. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => STAGE_BY_WORDING.get(palletKey(wording)), gaps: [],
  gapNote: (_code, wording) => (isLandmarkHold(wording) ? HOLD_NOTE : NOTICE.test(wording.trim()) ? NOTICE_NOTE : undefined) };
