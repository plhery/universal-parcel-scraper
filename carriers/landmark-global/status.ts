import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// The pallet a parcel joins names its crossing and number: "Grouped when pallet scanned to crossing (DDU #1234)",
// "(SLC INTERPOST #1)", a crossing named by a word and its duty terms or a zone of a letter and a digit,
// "(EXAMPLE DDP #77)", "(EXAMPLE Z1 #8)", or by the post that takes it over, "(CANADA POST #20)". The map holds them
// as "(… #…)".
const PALLET = 'Grouped when pallet scanned to crossing (… #…)';
const PALLET_NUMBER = /^(grouped when pallet scanned to crossing \()(?:[a-z]{3}(?: interpost)?|[a-z]{3,12} (?:dd[pu]|[a-z]\d|post))( #)\d{1,10}(\))$/i;
const palletKey = (wording: string): string => wording.replace(PALLET_NUMBER, '$1…$2…$3');

const WORDINGS = new Map<string, ClassifiedStatus>([
  ['Delivered', { status: 'delivered', stage: 'delivered' }],
  ['Delivered - Delivery / deposit with non-recurring authority', { status: 'delivered', stage: 'delivered' }],
  ['Delivered to your community mailbox, parcel locker or apt./condo mailbox', { status: 'delivered', stage: 'delivered' }],
  // The delivery round, in Landmark's words and its partners' ("Out for delivery" beside Landmark's "Out for Delivery"),
  // and the partner's first round, which the shared rules read as a failed attempt for its "Delivery Attempt": the
  // failure, when there is one, is a later row.
  ...['Onboard for delivery', 'Item out for delivery', 'Item in delivery', 'Out for Delivery', 'Out for delivery', 'Out for delivery - First Delivery Attempt']
    .map(wording => [wording, { status: 'out_for_delivery', stage: 'out_for_delivery' }] as [string, ClassifiedStatus]),
  ['Shipment Data Uploaded', { status: 'pending', stage: 'registered' }],
  // The data alone, at the minute of the upload, which the shared rules read as transit for its "arrived".
  ['Data upload, shipments not yet arrived at HUB', { status: 'pending', stage: 'registered' }],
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
    // Evri's depot handing the parcel to its courier, who confirms receipt before delivering.
    'Out For Delivery To Courier',
    // The hand-over to the destination's postal operator for the last mile, which the shared rules read as a delivery.
    'Item deposited to local postal operator',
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
    // The parcel sent on to the delivery facility nearest the recipient.
    'Redirected to Local Delivery Facility',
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

/** Each label's stage by its normalized wording, left out where two labels fold together with different stages. */
const STAGE_BY_WORDING = new Map<string, Stage | undefined>();
for (const [label, { stage }] of WORDINGS) {
  const wording = normalizeStatusWording(label);
  STAGE_BY_WORDING.set(wording, STAGE_BY_WORDING.has(wording) && STAGE_BY_WORDING.get(wording) !== stage ? undefined : stage);
}

/** What the map says about one scan: Landmark's own label, as the parser reads it; a delivery is stored as "Delivered". */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => STAGE_BY_WORDING.get(palletKey(wording)), gaps: [],
  gapNote: (_code, wording) => (isLandmarkHold(wording) ? HOLD_NOTE : undefined) };
