/**
 * PostNL status vocabulary.
 *
 * Every event carries a `category` token next to its localized
 * `status_description`. Categories are the primary signal. The English
 * labels refine the overloaded Processing, Transit and Customs categories,
 * which also cover sorting, acceptance and customs release.
 * Categories are matched case-insensitively after trimming, because the
 * international tracker has been seen returning them capitalized
 * ("Pre-advised") and lower case in the same history.
 *
 * `unsuccesfull` is PostNL's own spelling; the corrected spelling is mapped
 * alongside it so a fix upstream does not silently lose the classification.
 */
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { respelled } from '../../core/status/spelling.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const CATEGORY_STATUS = new Map<string, ClassifiedStatus>([
  ['pre-advised', { status: 'pending', stage: 'registered' }],
  ['preparing', { status: 'pending', stage: 'registered' }],
  ['processing', { status: 'in_transit', stage: 'accepted' }],
  ['departed', { status: 'in_transit', stage: 'in_transit' }],
  ['arrived', { status: 'in_transit', stage: 'in_transit' }],
  ['in transit', { status: 'in_transit', stage: 'in_transit' }],
  ['transit', { status: 'in_transit', stage: 'in_transit' }],
  ['customs', { status: 'in_transit', stage: 'customs' }],
  ['out for delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['pick-up point', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['delivered', { status: 'delivered', stage: 'delivered' }],
  ['unsuccesfull', { status: 'exception', stage: 'failed_attempt' }],
  ['unsuccessful', { status: 'exception', stage: 'failed_attempt' }],
  ['undelivered', { status: 'exception', stage: 'failed_attempt' }],
  ['returned', { status: 'exception', stage: 'returned' }],
  ['exception', { status: 'exception', stage: 'exception' }],
]);

export { CATEGORY_STATUS as POSTNL_STATUS };

const IN_TRANSIT: ClassifiedStatus = { status: 'in_transit', stage: 'in_transit' };

/** PostNL has an item the country of destination sent back, on its way to its shipper. */
const BACK_AT_POSTNL = 'the item has been returned and arrived at postnl';

/** Exact English labels that refine an overloaded category, lowercase without final punctuation. */
const LABEL_STATUS = new Map<string, ReadonlyMap<string, ClassifiedStatus>>([
  ['customs', new Map([['the item is released by customs', IN_TRANSIT]])],
  ['processing', new Map([
    ['the item has arrived at the domestic sorting centre', IN_TRANSIT],
    ['the item is at the local sorting centre', IN_TRANSIT],
    ['the item is on transport to the local sorting centre', IN_TRANSIT],
    ['the item is at the local delivery office', IN_TRANSIT],
    ['driver is en route to the pickup location', IN_TRANSIT],
    ['the item is out for delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ])],
  ['transit', new Map([
    // PostNL's own acceptance scans.
    ...['consignment received at the postnl acceptance centre',
      'the shipment is handed over in bulk final acceptance of the item to be confirmed',
    ].map((label): [string, ClassifiedStatus] => [label, { status: 'in_transit', stage: 'accepted' }]),
    // The customs declaration filed ahead of the item, usually before PostNL has it: its data, not a scan.
    ['pre-declaration of the item has been received by customs', { status: 'pending', stage: 'registered' }],
  ])],
  // Its x-ray found something PostNL does not carry: the item stops there, before any delivery.
  ['unsuccesfull', new Map([['arrived at postnl – item not allowed (x-ray) and rejected', { status: 'exception', stage: 'exception' }]])],
  // "Will be returned" can still end in a new delivery attempt; the first two are the return itself, ended and under
  // way. An item nobody claimed, at customs for instance, had no attempt at all.
  ['undelivered', new Map([
    ['undeliverable item, has been returned to shipper', { status: 'exception', stage: 'returned' }],
    [BACK_AT_POSTNL, { status: 'exception', stage: 'exception' }],
    ['the item is unclaimed and will be returned to sender', { status: 'exception', stage: 'exception' }],
  ])],
]);

/**
 * Scans their status number stages, whatever their wording. PostNL's acceptance: 173 is the
 * acceptance centre's receipt and 3116 the bulk handover, and a universal provider relays 3116 as
 * "Arrive at transit country or district". Under Preparing, whose other statuses come before PostNL
 * has the item, 3179 ("Item is being processed") is the sorting centre's step after the acceptance,
 * seconds before 3178 bags the item, and 2024 ("The item is ready for transport to the last mile
 * carrier") follows it there, the item readied to leave: in transit whether or not the history shows 3179.
 */
const CODE_STATUS = new Map<string, ReadonlyMap<string, ClassifiedStatus>>([
  ['transit', new Map(['173', '3116'].map((code): [string, ClassifiedStatus] => [code, { status: 'in_transit', stage: 'accepted' }]))],
  ['preparing', new Map(['3179', '2024'].map((code): [string, ClassifiedStatus] => [code, IN_TRANSIT]))],
]);

/** A category as the maps key it: trimmed, in lower case. */
export function categoryKey(category: unknown): string {
  return (typeof category === 'string' ? category : '').trim().toLocaleLowerCase('en-US');
}

/** Whether a label says the item is on its way back to its shipper. */
export function postNLReturning(description: unknown): boolean {
  return typeof description === 'string' && labelKey(description) === BACK_AT_POSTNL;
}

/** The status and stage for one PostNL event category, its label and status number, or undefined when unmapped. */
export function postNLStatus(category: unknown, description?: unknown, status?: string): ClassifiedStatus | undefined {
  const code = categoryKey(category);
  const label = (typeof description === 'string' ? description : '').trim().toLocaleLowerCase('en-US').replace(/[.!]+$/, '');
  return LABEL_STATUS.get(code)?.get(label) ?? (status ? CODE_STATUS.get(code)?.get(status) : undefined) ?? CATEGORY_STATUS.get(code);
}

/**
 * Labels of PostNL's domestic tracker seen on parcels, as `labelKey` writes them: those the shared wording rules read
 * wrong, and its pre-advice and sorting scans. Its observations carry no category.
 */
const DOMESTIC_STAGE = new Map<string, Stage>([
  ['shipment expected, but not yet arrived or processed at postnl', 'registered'],
  ['not yet processed by postnl', 'registered'],
  ['shipment not physically presented to postnl', 'registered'],
  // Observation code A98: the sender's pre-advice, completed by PostNL, beside the announcement ("Pre-alerted shipment
  // enriched by PostNL management").
  ["postnl has the shipment's data", 'registered'],
  // Observation code A71, in the second of the item's pre-advice on the international tracker, and A03, minutes before a
  // depot's second receipt of the parcel, where a registration after a movement reads in transit.
  ['shipment registered', 'registered'],
  ['shipment received by postnl', 'accepted'],
  // Observation code V50: PostNL's receipt in shorter words, after the pre-advice.
  ['received by postnl', 'accepted'],
  // PostNL's check of the parcel it takes in, with the surcharge it asked for settled, at the minute of its receipt.
  ['shipment checked. additional payment completed', 'accepted'],
  // Observation code X17: weighed at PostNL's exchange office for mail abroad, before the transport there.
  ['shipment weighed and weight determined at imec', 'in_transit'],
  // Observation code J40 ("Pre-alerted and sorted on journey"): sorted into a driver's round, minutes after the sorting
  // centre's scan.
  ['sorted on the way', 'in_transit'],
  // Observation code J04: scanned into a driver's round the same way, minutes after the sort (J01).
  ['pre-alerted and scanned on journey', 'in_transit'],
  // The sender's drop-off at a PostNL parcel machine, observation code C02, after the pre-advice: PostNL's first scan.
  ['scanned at postnl self-service point', 'accepted'],
  ['driver is en route', 'out_for_delivery'],
  // Observation code I01: the delivery, to the door or into a parcel locker; a locker's own notice (J23) follows it
  // minutes later, so a parcel put in a locker reads as ready for pickup.
  ['shipment delivered', 'delivered'],
  // Observation code Z01: the delivery abroad, which the post there can report again after a round it took back.
  ['yes! your shipment has been delivered to the recipient', 'delivered'],
  ['shipment can be collected at the parcel locker', 'ready_for_pickup'],
  ['shipment sorted in sorting centre', 'in_transit'],
  ['shipment has been sorted', 'in_transit'],
  ['shipment is ready for transport to the country of destination', 'in_transit'],
  // Observation code Q11: packed for the transport abroad, hours after the sorting and before the border.
  ['parcel linked to packaging tool', 'in_transit'],
  // Observation code Q16: the depot sending the parcel on towards the destination country, after the packing.
  ['package in depot, goes enroute to country of destination', 'in_transit'],
  // A parcel PostNL delivers abroad: the border, the destination's sorting centre, then its rounds.
  ['your parcel has crossed the border', 'in_transit'],
  // Observation code X09, in the second of the border's crossing: the destination expects the parcel, which it has not
  // sorted yet. The parcel is on its way, not back at the sender's pre-advice.
  ['shipment expected, but not yet in sorting process', 'in_transit'],
  // Observation code X02: the parcel in its destination country, before the sorting centre there.
  ['yes! your shipment has arrived in the destination country', 'in_transit'],
  // Observation codes X03 and X04: the destination's customs at work on the parcel, then its release to the post there.
  ['arrived in destination country, customs clearance in progress', 'customs'],
  ['shipment has been released from customs and forwarded to the addressee', 'in_transit'],
  // Observation code X07: sorted in the destination country, days after the arrival there (X02).
  ['shipment sorted in country of destination', 'in_transit'],
  ["your parcel's at a sorting centre in the destination country", 'in_transit'],
  // Observation code X52: hours after that sorting (X07), waiting there for the destination's rounds.
  ['your parcel is awaiting delivery in the destination country', 'in_transit'],
  // Observation code Y33: the evening after a round abroad (Y05), which goes out again the next working day.
  ['delivery postponed until the following working day', 'in_transit'],
  ['your shipment is on its way to the recipient', 'out_for_delivery'],
  ["we missed you; we'll try again", 'failed_attempt'],
  // Observation code Y02: the round abroad (Y05) that found nobody.
  ['we missed you; shipment not delivered', 'failed_attempt'],
  // Observation code Y01: the round ended without a delivery, the address being wrong.
  ['shipment not delivered; incorrect address', 'failed_attempt'],
  // Observation code K70: nobody took the parcel at the door, so it goes to a PostNL point; then the driver hands it to
  // that point during the round (J21), where it waits for the recipient.
  ['delivery unsuccessful, shipment will go to postnl outlet', 'failed_attempt'],
  // Observation code J55: the driver taking the parcel to that point, or to one in place of a full parcel locker.
  ['driver is en route to postnl location', 'in_transit'],
  ['transferred to pick-up location', 'ready_for_pickup'],
  // Observation codes J02 and J12, minutes after that hand-over: the parcel waits there for the recipient.
  ['shipment to be collected at postnl outlet', 'ready_for_pickup'],
  // Observation code I08, just before the locker's or the point's own notice.
  ['shipment available at postnl outlet', 'ready_for_pickup'],
  // Observation code X05, after the round that took it there: the same wait at a pick-up location PostNL does not run.
  ['shipment to be collected at pick-up location', 'ready_for_pickup'],
  // Observation code H03, after the reminders of a parcel waiting at a point: nobody collected it, and it goes back.
  ['shipment not collected, return to sender', 'exception'],
  // Observation code J42, before the day's round: the parcel locker the recipient chose has no free compartment, so the
  // parcel goes to a PostNL point instead. Nothing is asked of the recipient.
  ['no space in the parcel locker', 'in_transit'],
  // Observation code J30 ("Shipment held by Planning Desk"), hours after such a missed delivery or after a second receipt
  // of the parcel: the depot's planning desk keeps it for its next round or a PostNL point. A depot's step that names no
  // problem, in transit, as PostNL's receipt after it.
  ["held by postnl's planning desk", 'in_transit'],
  // Observation code J31, minutes before that desk holds the parcel: the same wait at the depot.
  ['held at the sorting channel', 'in_transit'],
  // A new delivery day, the morning after PostNL received the parcel and before any round: a delay, not an attempt.
  ["sorry, delivery time has been updated. we're unable to deliver your parcel today", 'in_transit'],
  // Observation code A65: the delivery moved to another day, before its round.
  ['shipment rescheduled', 'in_transit'],
  // A busy-period notice, observation code G03: the parcel still moves, a little slower.
  ["it's very busy. please allow for slightly slower delivery times. we'll deliver your parcel as soon as we can", 'in_transit'],
]);

/** The stage of one domestic tracker observation, or undefined when unmapped. Its labels write the apostrophe either way. */
export function postNLDomesticStage(description: string): Stage | undefined {
  return DOMESTIC_STAGE.get(labelKey(description));
}

/**
 * The domestic tracker's notes on whether the recipient can still change the delivery (codes A95
 * and A96) and on a new estimate (A19, in the same second as the driver's scan), and its system's own
 * marks, which say nothing to a reader: the PIOS notice (A04) in the second of PostNL's receipt of the
 * parcel, and the RCS notice (K50) and an observation labelled "empty" (K33), seconds after a receipt
 * at the depot, and an observation it gives no words (X15), seconds after a sorting. Not scans.
 */
const DOMESTIC_NOTICES = new Set(['delivery can be changed', 'delivery cannot be changed', 'eta changed', 'pios notice', 'rcs notice', 'empty', '']);

/** Whether a domestic tracker observation is one of its notes rather than a scan. */
export function postNLDomesticNotice(description: string): boolean {
  return DOMESTIC_NOTICES.has(labelKey(description));
}

/**
 * The domestic tracker's notices that name no step. The adapter leaves out the PIOS and RCS notices and the
 * observation labelled "empty", which rows stored before still show, and keeps the others without a stage: the apology
 * for a new delivery time (Y07 and Y08), at the minute of the round or after it, the first estimate of the delivery
 * time (A18), seconds after the sorting, the recipient's change of the delivery (A94), which can come before PostNL has the parcel, and the note that the parcel gets a new
 * label (P12), in the second of a sorting, after which it goes on under its original number.
 */
const DOMESTIC_NOTES = new Map<string, string>([
  ['signature for parcel receipt', "PostNL's record of the signature (observation code A80), in the second of the delivery or of the collection at a point: a proof, not a scan, so it keeps the stage of the scan before it."],
  ['pios notice', "PostNL's PIOS notice (observation code A04), in the second of its receipt of the parcel: it names no step, so it keeps the stage of the scan before it."],
  ['rcs notice', "PostNL's RCS notice (observation code K50), seconds after its receipt of the parcel at the depot: it names no step, so it keeps the stage of the scan before it."],
  ['empty', 'An observation PostNL labels "empty" (observation code K33), seconds after its receipt of the parcel at the depot: it names no step, so it keeps the stage of the scan before it.'],
  ['sorry, delivery time has been updated', "PostNL's notice of a new delivery time (observation codes Y07 and Y08), at the minute of the round or after it: not a scan, so it keeps the stage of the scan before it."],
  ['initial calculation of eta', "PostNL's first estimate of the delivery time (observation code A18), seconds after the sorting: a forecast, not a scan, so it keeps the stage of the scan before it."],
  ['delivery changed by customer', "The recipient's change of the delivery (observation code A94), which can come while PostNL still expects the parcel: an instruction, not a scan, so it keeps the stage of the scan before it."],
  ['shipment to be relabelled due to incorrect data. please use the original (3s) tracking code only',
    "PostNL's note that the parcel gets a new label for data it found wrong (observation code P12), in the second of a sorting, after which the parcel goes on under its original number: not a scan, so it keeps the stage of the scan before it."],
]);

/** Whether a domestic tracker observation is a notice that names no step, which keeps the stage of the scan before it. */
export function postNLDomesticNote(description: string): boolean {
  return DOMESTIC_NOTES.has(labelKey(description));
}

// The domestic tracker's reminder (observation codes A27, A24) that the parcel still waits in a parcel locker or machine, hours after it
// was put there, or (A25, numbered) at a PostNL outlet, a day after it was left there.
const LOCKER_REMINDER = /^(?:notifications: reminder \d{1,3} hours? in parcel (?:locker|machine)|reminder service notifications \(\d{1,2}\))$/;
const LOCKER_REMINDER_NOTE = "PostNL's reminder to the recipient (observation codes A27, A24, A25) that the parcel still waits in a parcel locker or machine or at a PostNL outlet: not a scan, so it keeps the stage of the scan before it.";

/** Whether a domestic tracker observation is the reminder of a parcel waiting in a locker, which the summary passes over. */
export function postNLLockerReminder(description: string): boolean {
  return LOCKER_REMINDER.test(labelKey(description));
}

/**
 * International item scans a universal provider relays without their category, lowercase without
 * final punctuation: statuses 3070, 8, 101, 301, 3033 and 3178, which the Transit category stages, 134,
 * 135 and 30, which the Arrived category stages, and 1233, 2004 and 1239, from before PostNL has the item.
 * The bulk's acceptance (3116) is left to the words: it reads as in transit after a flight, which a label alone can't tell.
 */
const RELAYED_STAGE = new Map<string, Stage>([
  // The shipper's data and its own steps with the item (statuses 1233, 2004 and 1239).
  ['the item is pre-advised to postnl', 'registered'],
  ['the item is at the shippers warehouse', 'registered'],
  ['the item is ready for shipment', 'registered'],
  // PostNL's work on the item it took in (status 3033).
  ['the item is being processed', 'in_transit'],
  ['the item is received by postnl', 'in_transit'],
  ['the item is at the postnl sorting center', 'in_transit'],
  ['the item is processed at the postnl sorting center', 'in_transit'],
  // The item bagged for its line after the sorting centre (status 3178).
  ['item is nested to commercial bag', 'in_transit'],
  // The item in its destination country, before the post there receives it (status 134).
  ['the item has arrived in the country of destination', 'in_transit'],
  // Its flight there (status 301), the consignment it came in (135) and the first step of the post there (30).
  ['the item is on transport to the country of destination', 'in_transit'],
  ['the consignment has arrived in the country of destination', 'in_transit'],
  ['the item has been processed in the country of destination', 'in_transit'],
  // FedEx International Connect's scans on the line it carries, as its own map reads its codes 198, 200 and 222.
  ['accepted at fedex processing centre', 'accepted'],
  ['shipment manifested for departure', 'in_transit'],
  ['departed site', 'in_transit'],
]);

/**
 * A label as the domestic maps key it: in the words results show (`respelled`), so PostNL's own words and a stored row's
 * find the same line, lowercase without final punctuation and with a straight apostrophe.
 */
function labelKey(description: string): string {
  return respelled(description).trim().toLocaleLowerCase('en-US').replace(/[.!]+$/, '').replace(/\u2019/g, "'");
}

/**
 * An international scan's provider code: its status number, a slash and its category as the map
 * keys it ("37/delivered"), since the category stages the scan. A scan without a category keeps
 * its number alone.
 */
export function postNLCode(status: string, category: unknown): string {
  const key = categoryKey(category).slice(0, 64);
  return key ? `${status}/${key}` : status;
}

/**
 * What the map says about one scan. An international scan stored with its category is staged by
 * that category, its label (the stored wording) and its status number, as the adapter stages it.
 * A domestic observation, or an international scan stored with its status number alone, is read by the
 * domestic tracker's labels, whole, as a universal provider relays them under PostNL's name, and by the
 * international item scans it relays without their category.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const [, status, category] = /^(\d{1,8})\/(.+)$/s.exec(code ?? '') ?? [];
    return category === undefined ? postNLDomesticStage(wording) ?? RELAYED_STAGE.get(labelKey(wording))
      : postNLStatus(category, wording, status)?.stage;
  },
  gaps: [],
  // A domestic label, so by its wording whatever observation code it comes with, as the map reads those.
  gapNote: (code, wording) => {
    if (code?.includes('/')) return undefined;
    return DOMESTIC_NOTES.get(labelKey(wording)) ?? (postNLLockerReminder(wording) ? LOCKER_REMINDER_NOTE : undefined);
  },
  wholeWording: true,
};
