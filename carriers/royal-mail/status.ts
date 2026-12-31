/**
 * Royal Mail status vocabulary.
 *
 * Summary categories come from the public application's statusCategoryIcon
 * vocabulary. Scan wording is matched separately: a collected scan may mean
 * carrier acceptance, while the summary category Collected means delivery.
 * `statuses.json` records the scan wording retained from prior art.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import { trackingLanguageStage, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** On its way back: the sender has it once it is "returned to sender". */
const RETURNING_TERMS = ['return to sender', 'returning to sender', 'being returned to sender'];
const RETURNED_TERMS = ['returned to sender'];
const FAILED_ATTEMPT_TERMS = [
  'delivery attempted', 'delivery attempt', 'delivery was attempted', 'no answer',
  'not delivered', 'unable to deliver', 'business closed', 'refused',
];
const EXCEPTION_TERMS = ['exception', 'delayed', 'delay', 'damaged', 'lost', 'customs charges', 'held'];

// "Due to be delivered today", the round, as EVKPD and EVGPD read it, also comes without its code.
const OUT_FOR_DELIVERY_TERMS = ['out for delivery', 'out-for-delivery', 'on delivery', 'due to be delivered today'];
const READY_FOR_PICKUP_TERMS = ['ready for collection', 'ready to collect', 'available for collection'];
const REGISTERED_TERMS = ['manifest', 'label created', 'information received', 'order received', 'sender preparing'];
const ACCEPTED_TERMS = ['accepted', 'received', 'item received', 'collected', 'posted', 'handed over'];
const CUSTOMS_TERMS = ['customs', 'clearance'];
// "Departure" as postal-union lines word it, such as "Departure for domestic network of destination country", which an
// origin post sends for an item that has reached the UK and a universal provider relays under Royal Mail.
const IN_TRANSIT_TERMS = ['despatched', 'dispatched', 'redirected', 'in transit', 'on its way', 'in-transit', 'arrived', 'departed', 'departure', 'processing', 'distribution centre', 'distribution center', 'mail centre', 'delivery office'];

// Codes present in the public tracking application's full-history response.
// Several movement scans share "Item Received", which alone cannot place them.
// The sender's despatch notice and a booked collection precede acceptance.
const EVENT_STAGES = new Map<string, Stage>([
  ['EVKOP', 'delivered'],
  // The delivery office handing an item to the Post Office branch that keeps it for its recipient
  // ("Delivered to your collection point"), before the branch's own "Available for collection".
  ['EVKLC', 'in_transit'],
  // The same hand-over, "Delivered to Your Collection Point by" the office, an hour before the branch's scan.
  ['EVKLS', 'in_transit'],
  ['EVKDN', 'delivered'],
  ['EVGPD', 'out_for_delivery'],
  ['EVKPD', 'out_for_delivery'],
  ['EVIMC', 'in_transit'],
  ['EVIAV', 'in_transit'],
  ['EVDAC', 'in_transit'],
  ['EVDAV', 'in_transit'],
  ['EVIPP', 'in_transit'],
  ['EVGID', 'in_transit'],
  ['EVHAC', 'in_transit'],
  ['EVHOE', 'in_transit'],
  // The same departure, named by the country rather than the office of exchange, minutes before EVHOE.
  ['EVHOI', 'in_transit'],
  ['EVIIS', 'in_transit'],
  ['EVBAH', 'in_transit'],
  ['EVJOE', 'in_transit'],
  ['EVJDU', 'in_transit'],
  // The item presented to the destination country's customs, which the destination post's own
  // tracker words "Item sent to Customs" in the same minute; EVJBA and EVJIN come in that minute too.
  ['EVJIC', 'customs'],
  ['EVJBA', 'customs'],
  ['EVJIN', 'customs'],
  // The release ends the customs stage, as the summary category "Released from customs" does.
  ['EVJIA', 'in_transit'],
  // Stopped at customs for papers that do not suffice: the destination's post words the same stop
  // as an item it cannot deliver in its country.
  ['EVHID', 'exception'],
  // After a missed delivery: the redelivery round comes as its own scan, and the item kept at a
  // Customer Service Point waits for its recipient, who can also book a redelivery. EVNAE says
  // the same in the same words, minutes after the round it missed, without a scan of the attempt.
  ['EVNAR', 'failed_attempt'],
  // The same, for another try that day.
  ['ASRXS', 'failed_attempt'],
  // The round could not deliver to the address it was given ("incorrect address"); the next morning
  // the item waits at the Customer Service Point under EVNDA.
  ['EVKAI', 'failed_attempt'],
  // The same with a recipient not known there.
  ['EVKGA', 'failed_attempt'],
  ['EVNDA', 'ready_for_pickup'],
  ['EVNAE', 'ready_for_pickup'],
  // The delivery office readies the item for its next round, after a missed round or a paid customs fee; the
  // round comes as its own scan. The shared wording rule took "prepared" for the sender's preparation.
  ['EVNSR', 'in_transit'],
  // A round that could not attempt the delivery: a missed delivery, as EVKAI's.
  ['EVNDN', 'failed_attempt'],
  // A delivery office's own delivery, to a business or a box that collects there: the summary
  // turns delivered with this scan as the last event.
  ['EVNFS', 'delivered'],
  // The recipient's own collection from the Customer Service Point, worded as EVNCE is: the
  // summary turns delivered with this scan as the last event.
  ['EVNOC', 'delivered'],
  // The recipient's collection from the Post Office branch or locker that kept the item, "Collected" after its
  // "Available for collection" at the same place: the summary turns delivered with this scan as the last event.
  ['EVPLC', 'delivered'],
  // The same collection under another code, a minute after the branch's "Available for collection".
  ['EVYCL', 'delivered'],
  // The same from a locker, "Collected" after its "Available for collection" (LOCFP) at the same locker.
  ['LOCFM', 'delivered'],
  // The same at a parcel shop: "Ready to collect", then "Parcel collected" by the recipient at that shop,
  // after which the summary calls the item collected with this scan as the last event.
  ['PSPLA', 'ready_for_pickup'],
  ['PSPLC', 'delivered'],
  ['EVCAD', 'accepted'],
  ['EVPPA', 'accepted'],
  ['LOPPA', 'accepted'],
  // Posted in a postbox, then the proof of posting checked: both before Royal Mail's first receipt.
  ['PBIDO', 'accepted'],
  ['EVTPC', 'accepted'],
  ['EVAIP', 'registered'],
  ['EVAIE', 'registered'],
  ['ECCSB', 'registered'],
  // The same booking changed, as after a collection the courier could not make (EVCNA): still not with Royal Mail.
  ['ECCRA', 'registered'],
]);

export function royalMailEventStage(code: string): Stage | null {
  return EVENT_STAGES.get(code) ?? null;
}

// Codes the map leaves without a stage on purpose: a "collected" that is not an acceptance, and a retention that moves nothing.
const UNSTAGED_EVENTS: ReadonlyMap<string, string> = new Map([
  ['EVNSC', 'Collected and signed at a Customer Service Point: seen just before a booked redelivery, and it could as well be the recipient collecting the item.'],
  ['EVNCE', 'Collected from a Customer Service Point: seen just before a booked redelivery, and it could as well be the recipient collecting the item.'],
  ['EVNCO', 'Collected from a Customer Service Point, worded as EVNCE is: the delivery only when the summary calls the item collected on it.'],
  ['EVNRT', 'The delivery office keeps the item, seconds after holding it for a fee to pay: no movement, so the item keeps the stage of the scan before it. Right after a round the parser reads it in transit: the round came back with the item.'],
  // Seen after a booked collection and before Royal Mail's first "Item Received", followed by the collection marked
  // failed by the system: the item had not reached its recipient.
  ['EVNLC', 'Delivered to a Customer Service Point after a booked collection and before Royal Mail\'s first receipt: not the recipient\'s delivery, so the item keeps the stage of the scan before it.'],
  ['EVFNA', 'A booked collection marked as failed by the system: no movement, so the item keeps the stage of the scan before it.'],
  ['EVCNA', 'A booked collection the courier could not make, the item not ready when called for: no movement, so the item keeps the stage of the scan before it.'],
  ['AORXS', 'A redelivery booked after a failed attempt: a notice and no scan, so the item keeps the stage of the scan before it.'],
  ['ANRXS', 'A redelivery to a neighbour booked during the round: a notice and no scan, so the item keeps the stage of the scan before it.'],
]);

/**
 * A scan's stage by its code, else by its wording, unless the code leaves it without one on purpose.
 * A round that could not deliver whose wording sends the item back to its sender ("Incorrectly addressed. Returned
 * to sender.") starts the way back, an exception: the item can go out again, and the summary names the return later.
 */
export function royalMailScanStage(code: string, description: string): Stage | undefined {
  const coded = royalMailEventStage(code);
  if (coded === 'failed_attempt' && (royalMailReturning(description) || royalMailStage(description) === 'returned')) return 'exception';
  return coded ?? (UNSTAGED_EVENTS.has(code) ? undefined : royalMailStage(description) ?? undefined);
}

const SUMMARY_STAGES = new Map<string, Stage>([
  ["we're expecting it", 'registered'],
  ["we've got it", 'accepted'],
  ['left origin country', 'in_transit'],
  ['in customs', 'customs'],
  ['released from customs', 'in_transit'],
  ['left the uk', 'in_transit'],
  ['in transit', 'in_transit'],
  ['ready for delivery', 'in_transit'],
  ['delivery attempted', 'failed_attempt'],
  ['pending', 'pending'],
  ['returned to sender', 'returned'],
  ['delivered', 'delivered'],
  ['collected', 'delivered'],
  ['duplicate identified', 'exception'],
  ['restricted or prohibited contents', 'exception'],
]);

export function royalMailSummaryStage(category: string, description: string): Stage | null {
  return SUMMARY_STAGES.get(category.trim().toLocaleLowerCase('en-US')) ?? royalMailStage(description);
}

/** Whether words say that the item goes back to its sender, who does not have it yet. */
export function royalMailReturning(text: string): boolean {
  const value = text.toLocaleLowerCase('en-US');
  return RETURNING_TERMS.some((term) => value.includes(term));
}

/**
 * Classify Royal Mail status prose. Returns null when nothing matches, so
 * callers leave an event unstaged rather than invent a stage.
 */
export function royalMailStage(text: string): Stage | null {
  const value = text.toLocaleLowerCase('en-US');
  if (!value) return null;
  if (royalMailReturning(value)) return 'exception';
  if (RETURNED_TERMS.some((term) => value.includes(term))) return 'returned';
  if (FAILED_ATTEMPT_TERMS.some((term) => value.includes(term))) return 'failed_attempt';
  if (/^(?:delivered\b|(?:your )?item (?:was |has been )?delivered\b)/.test(value)) return 'delivered';
  if (OUT_FOR_DELIVERY_TERMS.some((term) => value.includes(term))) return 'out_for_delivery';
  if (READY_FOR_PICKUP_TERMS.some((term) => value.includes(term))) return 'ready_for_pickup';
  // A customs line the shared rules read as cleared ("Cleared customs") is a step in transit.
  if (CUSTOMS_TERMS.some((term) => value.includes(term))) return trackingLanguageStage(text) === 'in_transit' ? 'in_transit' : 'customs';
  if (EXCEPTION_TERMS.some((term) => value.includes(term))) return 'exception';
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

/** The result-level status for summary and scan wording. */
export function royalMailStatus(text: string): CarrierStatus {
  const stage = royalMailStage(text);
  if (stage) return statusForStage(stage);
  return 'unknown';
}

/** What the map says about one scan: its event code, else its wording, as the parser reads them. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => royalMailScanStage(code ?? '', wording),
  gaps: [...UNSTAGED_EVENTS].map(([code, note]) => ({ code, note })),
};
