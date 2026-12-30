/**
 * USPS status vocabulary.
 *
 * The tracking page renders English prose (the status banner and the history
 * rows) with no stable per-event code, so wording is matched on substrings.
 * The map produces a result-level `CarrierStatus` and, when the wording is
 * recognized, the event `Stage`.
 *
 * Wording provenance: the official Tracking API vocabulary and its published
 * examples (DELIVERED, OUT FOR DELIVERY, IN TRANSIT, PRE-SHIPMENT, ALERT,
 * NOTICE LEFT, ARRIVED, DEPARTED, ACCEPTED, PICKED UP — prior art), and USPS's
 * list of its domestic scan events, whose status categories tell a label's
 * stage where its words mislead a keyword (`OFFICIAL_LABELS`).
 * `statuses.json` holds the full list.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import { trackingLanguageStage, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// USPS's "Refused" is the addressee refusing the item, which USPS returns to the sender. "Forward Expired" is the
// addressee's mail-forwarding order having expired, and "Moved, Left no Address" the addressee gone without one: USPS
// cannot forward the item and returns it to the sender too. Unlike an address USPS could not deliver to, there is
// no address left to resolve, so the item does not go out again. Each starts the way back, an exception until USPS
// delivers the item to its sender.
const RETURN_TERMS = ['return to sender', 'returned to sender', 'returning to sender', 'refused', 'forward expired',
  'moved, left no address'];
// The item back with its sender, whether or not the history has the scan that started its return: "Delivered, To Original
// Sender", which USPS files under Delivered like a delivery to the recipient.
const SENT_HOME = /\bdelivered,? to (?:the |its )?original sender\b/;
// An address the carrier could not deliver to ("Insufficient Address", "No Such Number", "Addressee Unknown") ends the round;
// the item can go out again once the address is resolved. A destination post abroad reports its own
// unsuccessful delivery as "Attempted Delivery Abroad", or its round finding nobody as "Addressee not available - Will
// attempt delivery on next working day".
const FAILED_ATTEMPT_TERMS = [
  'delivery attempted', 'delivery attempt', 'attempted delivery', 'notice left', 'no access',
  'receptacle blocked', 'business closed', 'no secure location', 'no authorized recipient',
  'missed delivery', 'redelivery', 'unclaimed', 'vacant', 'no such number', 'insufficient address', 'addressee unknown',
  'addressee not available',
];
const EXCEPTION_TERMS = ['alert', 'exception', 'damaged', 'lost', 'seized', 'dispute', 'held for pickup'];
// An item handed to an agent for its final delivery ("Tendered to Agent for Final Delivery", "Delivered to Agent for
// Final Delivery") is USPS's delivery: USPS files it under Delivered, and dates its own Delivered row at that minute.
const DELIVERED_TERMS = ['delivered', 'agent for final delivery'];
const OUT_FOR_DELIVERY_TERMS = ['out for delivery'];
// The delivering post office's arrival ("Arrived at Post Office") comes before the delivery round, so it is transit;
// a parcel waits there for its recipient only once it is held.
const READY_FOR_PICKUP_TERMS = ['available for pickup', 'available for pick-up', 'pickup', 'pick up', 'held at post office'];
// A shipping partner holds the item before USPS does. Its pickup ("Picked Up by Shipping Partner, USPS Awaiting Item")
// accepts the item, and its facilities' arrivals and departures move it: "USPS Awaiting Item" says only that USPS has
// not received it yet, which does not make these scans a label. USPS's sentence for them reads the same way
// ("Your item departed a shipping partner facility at …").
const PARTNER_ACCEPTED = /\bpicked up by (?:a )?shipping partner\b/;
const PARTNER_IN_TRANSIT = /\b(?:arrived|departed)(?: at)?(?: a)? shipping partner facility\b/;
// A label printed at the counter is dated by its day alone; the item's acceptance is the scan of it that follows.
// A merchant's notice that it received the order ("Merchant Order Receipt Notification") comes before any label.
const REGISTERED_TERMS = [
  'pre-shipment', 'preshipment', 'shipping label created', 'label created', 'shipping label printed',
  'acceptance pending', 'usps awaiting item', 'awaiting item', 'order received', 'merchant order receipt', 'origin post is preparing',
];
// A facility arrival ("Arrived at USPS Facility") follows acceptance: it is transit. Incoming
// international mail shows the origin post's posting as "Acceptance", and a Post Office counter
// its receipt for an item handed in as "USPS electronic receipt of item for mailing".
const ACCEPTED_TERMS = [
  'accepted', 'acceptance', 'in possession of item', 'receipt of item for mailing', 'picked up', 'picked-up', 'tendered',
  'shipment received',
];
// The destination post holding an international item until the recipient pays its import charges
// ("Payment of charges - Item being held, addressee being notified"), as the post's own customs-fee hold reads it.
const CUSTOMS_TERMS = ['customs', 'clearance', 'payment of charges'];
// "Awaiting Delivery (Scan)" ends a delivery day without a delivery scan, at about 9 pm local time; USPS then
// expects the delivery the next business day.
// A destination post abroad checking an address it could not sort to ("Incorrect Address - Addressee's Address Being
// Verified"), at the minute of its own row that the item was misrouted and its delivery is late: no round was tried.
// "Rescheduled to Next Delivery Day" closes a round the same way, at the end of the day, with no attempt.
// A destination post's delivery office abroad has the item ("Held at Delivery Depot/Delivery Office") minutes or hours
// before its first round; after a missed one, the item waits there for its recipient (`isUspsOfficeHold`).
const IN_TRANSIT_TERMS = [
  'awaiting delivery', 'rescheduled to next delivery day', 'delivery delay, local weather issue', 'in transit', 'on its way', 'in-transit', 'arrived', 'departed', 'departure',
  'arrival', 'processed', 'processing', 'distribution center', 'sorting facility',
  'en route', 'in route', 'forwarded', 'transferred', 'tendered to', 'dispatch', 'address being verified',
  'held at delivery depot', 'held at delivery office',
];

/**
 * Labels of USPS's list of scan events that the terms above misread or miss, by what the list says of them: a round
 * after a missed one, an item collected from a locker, one back from customs, and one USPS holds, disposed of or sent
 * to its recovery center, which reaches nobody without a new step.
 */
const OFFICIAL_LABELS: ReadonlyArray<readonly [RegExp, Stage]> = [
  // USPS has the shipment this item came in and has not scanned the item itself yet: it has left its sender.
  [/^shipment received,? package acceptance pending\b/, 'accepted'],
  [/^out for redelivery\b/, 'out_for_delivery'],
  // The office preparing the next round, and the recipient's request for one. The round that ends in a new day says
  // "Redelivery Scheduled for Next Business Day".
  [/^(?:prepared for redelivery\b|redelivery scheduled\b(?! for next business day))/, 'in_transit'],
  [/^picked up, smart parcel locker\b/, 'delivered'],
  [/^received by u\.s\. postal service from u\.s\. customs\b/, 'in_transit'],
  [/^undeliverable to recipient by agent\b/, 'failed_attempt'],
  [/^(?:disposed by post office|(?:sent to|arrived at) mail recovery center|held for mailability determination|intercepted)\b/, 'exception'],
  [/^(?:potentially hazardous or otherwise unmailable item held|item (?:overweight|oversize|damaged), pick ?up at facility)\b/, 'exception'],
  [/^oversize ?\/ ?overweight item picked up by customer\b/, 'exception'],
];

/** Whether a destination post's delivery office abroad holds the item, which only the scans before it tell from a wait for its recipient. */
export const isUspsOfficeHold = (wording: string): boolean => /^held at delivery (?:depot|office)(?:\/delivery office)?$/i.test(wording.trim());

/** Whether USPS's wording starts the item's way back to its sender. */
export function uspsStartsReturn(text: string): boolean {
  const value = text.toLocaleLowerCase('en-US');
  return RETURN_TERMS.some((term) => value.includes(term));
}

/**
 * Classify USPS status prose. Returns null when nothing matches, so callers
 * leave an event unstaged rather than invent a stage. `hasEvents` reports an
 * existing history, which makes unrecognized wording "moving" rather than
 * "unknown" at the result level.
 */
export function uspsStage(text: string): Stage | null {
  const value = text.toLocaleLowerCase('en-US');
  if (!value || isUspsRedeliveryReminder(text)) return null;
  if (SENT_HOME.test(value)) return 'returned';
  const official = OFFICIAL_LABELS.find(([label]) => label.test(value.trim()));
  if (official) return official[1];
  if (uspsStartsReturn(text)) return 'exception';
  if (FAILED_ATTEMPT_TERMS.some((term) => value.includes(term))) return 'failed_attempt';
  if (DELIVERED_TERMS.some((term) => value.includes(term))) return 'delivered';
  if (OUT_FOR_DELIVERY_TERMS.some((term) => value.includes(term))) return 'out_for_delivery';
  if (/\bheld\b/.test(value) && CUSTOMS_TERMS.some(term => value.includes(term))) return 'customs';
  if (READY_FOR_PICKUP_TERMS.some((term) => value.includes(term))) return 'ready_for_pickup';
  // A customs line the shared rules read as cleared ("Cleared customs") is a step in transit.
  if (CUSTOMS_TERMS.some((term) => value.includes(term))) return trackingLanguageStage(text) === 'in_transit' ? 'in_transit' : 'customs';
  if (EXCEPTION_TERMS.some((term) => value.includes(term))) return 'exception';
  if (PARTNER_IN_TRANSIT.test(value)) return 'in_transit';
  if (PARTNER_ACCEPTED.test(value)) return 'accepted';
  if (REGISTERED_TERMS.some((term) => value.includes(term))) return 'registered';
  if (ACCEPTED_TERMS.some((term) => value.includes(term))) return 'accepted';
  if (IN_TRANSIT_TERMS.some((term) => value.includes(term))) return 'in_transit';
  return null;
}

export function statusForStage(stage: Stage): CarrierStatus {
  if (stage === 'delivered') return 'delivered';
  if (stage === 'out_for_delivery' || stage === 'ready_for_pickup') return 'out_for_delivery';
  if (stage === 'exception' || stage === 'failed_attempt' || stage === 'returned') return 'exception';
  if (stage === 'registered' || stage === 'pending') return 'pending';
  return 'in_transit';
}

/** The result-level status for banner and history wording. */
export function uspsStatus(text: string, hasEvents = false): CarrierStatus {
  const stage = uspsStage(text);
  if (stage) return statusForStage(stage);
  // Unrecognized wording only means "moving" once the shipment has scans.
  return hasEvents ? 'in_transit' : 'unknown';
}

/**
 * USPS's reminder to book a redelivery, sent days after its notice of a missed delivery while the item
 * waits: a notice, not a scan, so it keeps the stage of the scan before it.
 */
export const isUspsRedeliveryReminder = (wording: string): boolean =>
  /^reminder to schedule redelivery of your item(?: before .{1,40})?[.!]?$/i.test(wording.replace(/\s+/g, ' ').trim());

const REMINDER_NOTE = "USPS's reminder to book a redelivery, sent days after its notice of a missed delivery: a notice, not a scan, so it keeps the stage of the scan before it.";

const MISSING_MAIL = /^missing mail search request (?:initiated|notice|reminder|closed)\b/;
/** Whether a row, by its `normalizeStatusWording` wording, is the request to look for an item, with its number, or a notice about it: no scan. */
export const isUspsMissingMail = (wording: string): boolean => MISSING_MAIL.test(wording);
export const MISSING_MAIL_NOTE = 'A request to look for the item, not a scan, so the item keeps the stage of the scan before it.';

/** What the map says about one scan: USPS's scans carry no code, and their wording alone stages them. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => uspsStage(wording) ?? undefined,
  gaps: [{ wording: 'reminder to schedule redelivery of your item', note: REMINDER_NOTE }],
  gapNote: (_code, wording) => (isUspsMissingMail(wording)
    ? MISSING_MAIL_NOTE
    : isUspsRedeliveryReminder(wording) ? REMINDER_NOTE : undefined),
  returnTrip: "After Return to Sender Processed, Refused, Forward Expired or Moved, Left no Address, USPS's facility, out-for-delivery, missed-delivery and delivery scans are "
    + 'the item on its way back to the sender, as the adapter reads them.',
  startsReturn: (_code, wording) => uspsStartsReturn(wording),
};
