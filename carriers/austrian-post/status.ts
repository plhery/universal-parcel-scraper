import type { ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import type { Stage } from '../../generated/catalog.js';
import { listedReason, listedWording, NOTICES, startsReturn } from './reasons.js';

// The public website's SendungenApiSchemasExtension distinguishes the summary
// vocabulary from scan codes: a delivered scan can still carry status IZ.
const SUMMARY: Record<string, ClassifiedStatus> = {
  AV: { status: 'pending', stage: 'registered' },
  AN: { status: 'in_transit', stage: 'accepted' },
  IV: { status: 'in_transit', stage: 'in_transit' },
  IZ: { status: 'out_for_delivery', stage: 'out_for_delivery' },
  EB: { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // The return to the sender under way: post.at's help words an item that reached its sender as delivered (ZU).
  RE: { status: 'exception', stage: 'exception' },
  ZU: { status: 'delivered', stage: 'delivered' },
};

export function austrianPostSummaryStatus(code: string): ClassifiedStatus | undefined {
  return SUMMARY[code];
}

// The reasons for which the tracking page shows a delay (its Verzoegerung
// list) or a problem to resolve (Rufzeichen) instead of the estimate.
const ESTIMATE_HIDDEN = new Set([
  'AB', 'BC', 'BF', 'BS', 'EL', 'ELE', 'ET', 'FL', 'FT', 'GF', 'GG', 'HG', 'IF', 'NS', 'SH', 'SN', 'TG', 'XAV', 'XEU', 'XFA', 'XNB',
  'AC', 'AH', 'AM', 'AN', 'AV', 'AW', 'AX', 'CAC', 'CAF', 'CAH', 'CAM', 'CAN', 'CAV', 'CAW', 'CAX', 'CEU', 'CEV', 'CFA', 'CFU',
  'CGG', 'CIF', 'CNK', 'CNN', 'CNR', 'CNU', 'COS', 'CSH', 'CST', 'CTG', 'EU', 'EV', 'FA', 'FB', 'FU', 'FX', 'KG', 'NB', 'NN',
  'NR', 'NV', 'NZ', 'OB', 'OS', 'OV', 'OW', 'OX', 'PF', 'WD', 'ZVE', '2055', '2065',
]);

/**
 * Whether the tracking page shows the delivery estimate, given the summary
 * code and the newest scan's reason: only while the item is accepted, in
 * distribution or out for delivery, and not after one of those reasons or a
 * missed delivery.
 */
export function austrianPostShowsEstimate(summary: string, newestReason: string): boolean {
  if (summary !== 'AN' && summary !== 'IV' && summary !== 'IZ') return false;
  if (summary === 'IZ' && (newestReason === 'BH' || newestReason === 'BN')) return false;
  return !ESTIMATE_HIDDEN.has(newestReason);
}

// A delivery's wording. The recipient taking the parcel out of a Post
// Empfangsbox (reason ZPB) is its delivery, which the page sums up as ZU
// although the scan carries status IZ; putting it in the box (UPB or 2034)
// made it ready for collection, as the page's summary EB then says. Taking it
// out of a Poststation (ZAW), after EAW put it there, is a delivery too. So is the
// parcel handed to the recipient, "an Empfänger∗in übergeben", the one handed to
// a colleague at the delivery address, "an Kolleg∗in an Lieferadresse zugestellt", the one delivered at the address
// itself, "an Lieferadresse zugestellt", and the one put in the letterbox, "in Postkasten zugestellt", all also under IZ.
const DELIVERED = /\b(?:wurde zugestellt|wurde an (?:kolleg(?:[∗*:_/]?in)? an )?(?:der )?lieferadresse zugestellt|sendung in [a-zäöüß]*kasten zugestellt|aus post(?:empfangsbox|station) abgeholt|successfully delivered|^(?:sendung (?:wurde )?)?an empfänger(?:[∗*:_/]?in)? übergeben)\b/i;

// Scans of an item another post sends to Austria: the sending post's posting
// (BNT) or acceptance (ANI) and dispatch, as Austrian Post relays them, then its
// own processing once the item arrives. A letter put through the letterbox is
// delivered. Its own first scan of a parcel, filed under BEI while the summary
// reads AN, is the parcel received for transport.
const WORDINGS: Readonly<Record<string, ClassifiedStatus | undefined>> = {
  'zum transport erhalten': SUMMARY.AN,
  // The courier collecting a parcel from the Hermes shop it was handed in at (PUP), and the shop's acceptance logged
  // with it, seconds apart (BAU): the PaketShop's own scan (AN) accepted the parcel the day before.
  'sendung zum transport abgeholt': SUMMARY.IV,
  'annahme im hermes shop': SUMMARY.IV,
  'postaufgabe im ausland': SUMMARY.AN,
  'sendung wurde im ausland angenommen': SUMMARY.AN,
  'sendung in bearbeitung aufgabeland': SUMMARY.IV,
  'sendung für auslandstransport bereit': SUMMARY.IV,
  'sendung ins zielland unterwegs': SUMMARY.IV,
  // An item it sends abroad at the airport (EXP), before its flight to the destination country.
  'sendung ist am flughafen angekommen und ins zielland unterwegs': SUMMARY.IV,
  'sendung in bearbeitung österreich': SUMMARY.IV,
  // Processing at a logistics centre (BAU).
  'sendung im logistikzentrum in bearbeitung': SUMMARY.IV,
  eingeworfen: SUMMARY.ZU,
  // The parcel handed over at a logistics centre (IZ), worded for a recipient who takes it there or takes it on for its
  // own onward transport. The page sums the parcel up as delivered (ZU), and no scan follows.
  'sendung dem empfänger übergeben/zum weiteren transport an den empfänger übergeben': SUMMARY.ZU,
  // A notice (RU, reason HS) of a parcel a partner abroad keeps for its recipient to collect.
  'sendung zur selbstabholung hinterlegt': SUMMARY.EB,
  // The pickup code sent by email or text (PKI), after the parcel was ready at the outlet or pickup station.
  'abholcode per e-mail / sms versendet': SUMMARY.EB,
  // A notice (RU) that the parcel is sent on to the recipient's new address, logged with the round that takes it there.
  'sendung wird an ihre neue adresse nachgesendet': SUMMARY.IV,
  // A notice (RU) that the parcel could not be delivered, its recipient unknown or moved, and goes back to its sender.
  'sendung konnte nicht zugestellt werden, weil empfänger∗in unbekannt/verzogen ist. sendung geht zurück an versender∗in': SUMMARY.RE,
  // A notice (RU), hours after the round went out, that an address error keeps the parcel from being delivered. It
  // reports no attempt at the door: the address is the problem. Another round can follow the next day.
  'sendung kann wegen eines adressfehlers aktuell nicht zugestellt werden. weitere info folgt': { status: 'exception', stage: 'exception' },
  // A notice (CLA), with the address error's in the same minute, that the post asks the sender for information it lacks:
  // the parcel waits on the answer.
  'sendung ist in klärung mit versender∗in, weil uns informationen fehlen. weitere info folgt': { status: 'exception', stage: 'exception' },
  // A notice (RU) after the round that the parcel could not be delivered at the delivery address, whatever its reason.
  'sendung konnte nicht an der lieferadresse zugestellt werden. weitere info folgt in kürze': { status: 'exception', stage: 'failed_attempt' },
  // A notice (RU) of a delay from an unforeseen obstacle to the delivery, with no attempt at the door: the parcel goes on.
  'verzögerung - unvorhersehbares zustellhindernis': SUMMARY.IV,
  // A notice (RU) of a delay in processing the parcel, between the logistics centre's processing and the round the same
  // morning: nothing stopped, the parcel goes on.
  'verzögerung bei der bearbeitung der sendung': SUMMARY.IV,
  // A notice (RU, reason TV) after the round that the parcel will be delivered on an appointment with the recipient, in
  // German and in the page's English: it is off that round and waits for the agreed delivery.
  'zustellung nach terminvereinbarung': SUMMARY.IV,
  'item will be delivered on appointment': SUMMARY.IV,
  // Customs cleared an item from abroad (CUS), which goes on to its delivery.
  'zollprozess ist abgeschlossen. in folge wird die sendung zugestellt': SUMMARY.IV,
};
// A sentence's closing full stop does not change it.
const sentence = (text: string) => text.trim().replace(/\.$/, '').split(/\s+/).join(' ').toLowerCase();
const byWording = (text: string) => WORDINGS[sentence(text)];
// Customs scans of an item from abroad: the declaration or the customs process under way (CUS), the item
// stored while an obstacle to the declaration stands (LAG), a delay in customs
// with its reason after "Grund:" (CUD), and the recipient's reply to the
// obstacle (SN). The tracking page meanwhile asks the recipient for the
// missing documents.
const CUSTOMS = /^(?:sendung im zollanmeldungsprozess\. weitere info folgt\.|sendung ist im zollprozess\. weitere info folgt\.|lagereingang - zollanmeldungshindernis|sendung ist im zollprozess verzögert\. grund: .+|zollanmeldungshindernis - rückmeldung vom empfänger eingelangt)$/iu;
const customsScan = (text: string) => CUSTOMS.test(text.trim().split(/\s+/).join(' '));
const HELD_IN_CUSTOMS: ClassifiedStatus = { status: 'in_transit', stage: 'customs' };
const OUT_FOR_DELIVERY = /\b(?:in zustellung|out for delivery)\b/i;

const BY_STAGE: Partial<Record<Stage, ClassifiedStatus>> = {
  registered: SUMMARY.AV, accepted: SUMMARY.AN, in_transit: SUMMARY.IV, customs: HELD_IN_CUSTOMS, ready_for_pickup: SUMMARY.EB,
  failed_attempt: { status: 'exception', stage: 'failed_attempt' }, exception: { status: 'exception', stage: 'exception' }, delivered: SUMMARY.ZU,
};

export function austrianPostEventStatus(code: string, reason: string, text: string): ClassifiedStatus | undefined {
  const reasoned = listedReason(reason);
  if (reasoned === 'failed_attempt') return BY_STAGE.failed_attempt;
  if (reasoned === 'delivered' || DELIVERED.test(text) || byWording(text)?.stage === 'delivered') return SUMMARY.ZU;
  if (['EAW', 'HO', 'UPB', '2034'].includes(reason)) return SUMMARY.EB;
  if (startsReturn(code, reason, sentence(text))) return SUMMARY.RE;
  if (NOTICES.has(sentence(text))) return undefined;
  // The reason says what the list's own words leave out; wordings seen on parcels come first.
  const stage = reasoned ?? listedWording(sentence(text));
  const told = byWording(text) ?? (stage && BY_STAGE[stage]);
  if (told && ['exception', 'customs', 'ready_for_pickup', 'failed_attempt', 'delivered'].includes(told.stage)) return told;
  if (code === 'AZT' || OUT_FOR_DELIVERY.test(text)) return SUMMARY.IZ;
  // IMP is the arrival in the destination country, which the page files under distribution.
  if (told?.stage === 'accepted') return SUMMARY.AN;
  if (code === 'BEI' || code === 'PUG' || code === 'IMP' || transitScan(code, text)) return SUMMARY.IV;
  if (customsScan(text)) return HELD_IN_CUSTOMS;
  // Unmapped scan codes retain their wording for the host's classifier.
  return told ?? SUMMARY[code];
}

/**
 * A transit scan: the export hub gathers the item into an outgoing dispatch, the
 * logistics partner abroad processes it and breaks that dispatch up again, or the
 * item is in transit. The export code's "Tracking update" comes between the export
 * scan and the arrival in the destination country.
 */
function transitScan(code: string, text: string): boolean {
  const wording = text.trim().split(/\s+/).join(' ');
  if (code === 'EXP') return /^tracking update$/i.test(wording);
  return code === 'TRA' && /^(?:konsolidierung für (?:den )?export|sendung ist bei logistikpartner(?:[∗*:_/]?in)? in bearbeitung|auflösung einer konsolidierten sendung|transit)$/i.test(wording);
}

// The read's placeholder for a scan it has no wording for, under any code, as ANI after the round.
const PLACEHOLDER = 'unknown';
const PLACEHOLDER_NOTE = "The read's placeholder for a scan without wording: the tracking page lists the scan under its date "
  + 'alone, so the parcel keeps the stage the scans before it give.';

/**
 * What the map says about one scan by its code and wording. Most scans take
 * their stage from the reason as well (an IZ scan with reason BH is a missed
 * delivery), so the map answers only scans the reason cannot change: a
 * delivery's wording, the transit scans, the arrival in the destination
 * country (IMP), with or without wording unless it names a return or a
 * delivery round, which outrank the code, the customs scans and the wordings
 * above.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    if (DELIVERED.test(wording)) return 'delivered';
    if (startsReturn(code, '', sentence(wording))) return 'exception';
    const told = byWording(wording)?.stage ?? listedWording(sentence(wording));
    if (told === 'exception') return told;
    if (code === 'IMP' && !OUT_FOR_DELIVERY.test(wording)) return 'in_transit';
    if (code && transitScan(code, wording)) return 'in_transit';
    if (customsScan(wording)) return 'customs';
    return told;
  },
  gaps: [{
    // post.at's own label for ANI with reason PSP, which the read words "unknown".
    code: 'ANI', wording: 'sendung an paketstation im ausland angenommen',
    note: 'A parcel station abroad taking the parcel in (reason PSP), filed under acceptance after the round: it does not say '
      + 'whether the parcel waits there or goes on, so the parcel keeps the stage the scans before it give.',
  }],
  gapNote: (_code, wording) => (wording === PLACEHOLDER ? PLACEHOLDER_NOTE : NOTICES.get(sentence(wording))),
  returnTrip: "Once Austrian Post starts a return, its later scans take the parcel back, and it words the sender's delivery like any other.",
  startsReturn: (code, wording) => startsReturn(code, '', sentence(wording)),
};
