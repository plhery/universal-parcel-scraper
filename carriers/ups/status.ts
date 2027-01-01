/**
 * UPS status vocabulary.
 *
 * Nearly every scan in UPS's `GetStatus` reply carries a two-character
 * `actCode`, the official Track API's `status.code`. The code is the stable key: one wording can stand for two codes
 * ("Arrived at Facility" is both the origin scan `OR` and an arrival `AR`), and
 * the wording arrives HTML-escaped and reworded. The adapter maps the code to a
 * stage and leaves a scan with an unmapped code to the shared wording
 * classifier. A scan sent without a code is read by its exact wording only.
 *
 * The shipment detail also carries `progressBarType`, a coarse token, and
 * English prose. They decide the status only when the newest scan's code is
 * unmapped, and for the rendered page, which has no scans.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import type { RecipientAction, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { upsEnglish } from './language.js';

const EXCEPTION_TERMS = [
  'return to sender', 'returned', 'delivery attempted', 'we missed you',
  'not delivered', 'exception', 'action required',
];
const DELIVERED_TERMS = ['delivered', 'left at'];
const IN_TRANSIT_TERMS = [
  'on the way', 'in transit', 'we have your package', 'first ups possession',
  'departed', 'arrived', 'processing at ups facility',
];
const PENDING_TERMS = ['label created', 'manifest upload', 'shipment ready for ups'];
// A delivery still to come, as in "Your package will be delivered one business day later than expected."
const FUTURE_DELIVERY = /\b(?:will|to) be delivered\b/g;

/**
 * Classify UPS status prose. `hasEvents` reports that the shipment already has
 * a scan history, which is what makes unrecognized wording "moving" rather
 * than "unknown"; without it an unmapped phrase stays `unknown` on purpose.
 */
export function upsStatus(text: string, hasEvents = false): CarrierStatus {
  const value = text.toLocaleLowerCase('en-US').replace(FUTURE_DELIVERY, ' ');
  if (EXCEPTION_TERMS.some((term) => value.includes(term))) return 'exception';
  if (DELIVERED_TERMS.some((term) => value.includes(term))) return 'delivered';
  if (value.includes('out for delivery')) return 'out_for_delivery';
  if (hasEvents || IN_TRANSIT_TERMS.some((term) => value.includes(term))) return 'in_transit';
  if (PENDING_TERMS.some((term) => value.includes(term))) return 'pending';
  return 'unknown';
}

/**
 * `progressBarType` on a shipment detail, lowercased. It outranks the prose
 * because it is the value the page's own progress bar is driven by.
 */
export const UPS_PROGRESS_STATUS: Readonly<Record<string, CarrierStatus>> = {
  manifestupload: 'pending',
  firstupspossession: 'in_transit',
  intransit: 'in_transit',
  outfordelivery: 'out_for_delivery',
  delivered: 'delivered',
  exception: 'exception',
};

/**
 * The official Track API's status `type` letter: delivered, in transit, picked
 * up, manifest (a label, no parcel yet) and exception. Like the progress token,
 * it decides only when the newest scan's code is unmapped.
 */
export const UPS_STATUS_TYPE: Readonly<Record<string, CarrierStatus>> = {
  D: 'delivered',
  I: 'in_transit',
  P: 'in_transit',
  M: 'pending',
  X: 'exception',
};

/** Damage or missing contents reported on a parcel its receiver has, which can come weeks after the delivery. */
export const REPORTED_AFTER_DELIVERY: ReadonlySet<string> = new Set(['HE', '25', '64', 'HD']);

/** A change of address, day, service or access point, among the published codes below: the parcel goes on after it. */
const PUBLISHED_REQUESTS = '3Q 3R 3S 3U 3V 54 5S 5V 6G 6H 6I 6J 6K 6V 6Y 7C 7D 7Q AH AT HJ IJ LI O2 O5 O6 O7 Y7 ZD ZL';
/** The way back to the sender, or its announcement, among the published codes below. */
const PUBLISHED_RETURNS = '3N 4S 6C 7H 90 A1 CS H8 I1 KP O4 PP RV YJ YK';
/** A call, a message, a claim, a refund or an adjusted bill, among the published codes: it moves nothing. */
const PUBLISHED_NOTES = '4U 4W BQ BR BT CY D3 D5 D6 DD DT E5 E6 E7 EY FH FJ FQ GE HG K3 K5 K6 KO L9 LA LJ LN LO LQ PB T4 T5 T6 TA TD TK U1 U2 '
  + 'UH UL UM VH VI VJ Y2 Y3';

/**
 * UPS's published exception codes (linked in the README) that no reply has shown yet, by stage. Its scans reuse some of
 * those codes, `AR` or `OF` for instance, so a code seen live keeps the meaning of the replies (`ACTIVITY_STAGES`).
 * Codes about UPS's own data or measures are left out.
 */
const PUBLISHED_CODES: readonly (readonly [Stage, string])[] = [
  // A delay, a detour or a new plan: a missed transfer or connection, a missort, a transport late, broken down or
  // cancelled, the weather, a security screening.
  ['in_transit', '03 06 07 14 15 16 19 1I 1J 20 22 2A 2S 2V 31 3A 6D 6L 6N 6O 6P 6S 7G 7I 7N 7R 7S 7V 7X 7Y 7Z 87 8A 8C 8E 8F '
    + '96 97 AI CC CD CK CM CT D1 D4 D9 DC DF DG DH DR ED EO G6 GH GI H7 HA K2 LE LF MT RO S8 TH VL YI'],
  // Moving on: cleared, arrived or left, handed to an agent or a post office, found again, or its exception over.
  ['in_transit', '75 76 81 82 C1 KG LY UI VO W8 Y9 YG YR Z4 ZN'],
  // A change of address, day, service or access point: the parcel goes on after it.
  ['in_transit', PUBLISHED_REQUESTS],
  // Held for a government agency, a broker, or the papers and details clearance needs.
  ['customs', '2B 71 7M 7P 7U B3 B4 B6 B8 B9 BB BD BE BG BH BK BV BW BX CX DE E8 E9 EV EW L3 L5 MI NJ NK P9 R1 R5 R6 R7 R9 '
    + 'RA RB RC RD RE RJ RL RM RR RS RU RX RZ S1 S2 S4 S5 SF SK SL SM SP SR SS SV SY TE TG TT VP VT X1 X2 X3 X4 X5 '
    + 'X6 X7 X8 XB XC XE XH XJ XK XL XN XO XQ XR XS XT XU XW XY Y1 Y4 YO'],
  ['out_for_delivery', '84'],
  // At an access point or a UPS facility until the receiver collects it.
  ['ready_for_pickup', '5E E2 LZ UE'],
  // No one there or able to sign or pay, a place closed, or an access point that could not take the parcel.
  ['failed_attempt', '2X 3J 3L 52 55 5X 5Y 5Z 6Q 6R AY B1 C4 FM G7 G8 HQ KZ L1 YD ZM'],
  // An address to correct or a receiver who can't be found there.
  ['exception', 'AA AC AF AK AV AW AX A5 C8 DW E1 FA H1 H2 H3 H4 YF 5U'],
  // Refused, the charges included.
  ['exception', '7J AM AN AP AQ AS FE KI KQ KT L2 YE'],
  // Damaged, incomplete, lost, stolen, seized, abandoned or destroyed.
  ['exception', '13 24 25 26 27 63 64 65 66 67 69 8D A2 A3 A4 B7 BZ GJ GP GS GT GU GX GY HB HD HR NI R2 S9 TJ TP TU TV UO YL YM'],
  // Held for instructions or an investigation, or not accepted by UPS or customs.
  ['exception', '2R 47 4P 5C 5T 6W 6X 73 7O C9 CA CF CV CW ES EX HK HO I2 JD LU LV PD RI UN Y8'],
  // On its way back to the sender, or about to be.
  ['exception', PUBLISHED_RETURNS],
  // Collected where it was held, or handed over without the money due.
  ['delivered', 'FT HC'],
];

/**
 * `actCode` on each scan, as seen live. A delay or a delivery instruction keeps
 * the parcel in transit; an unlisted code is left to the wording classifier.
 */
const ACTIVITY_STAGES: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ...PUBLISHED_CODES.flatMap(([stage, codes]) => codes.split(' ').map((code) => [code, stage] as const)),
  // Shipper created a label; UPS does not have the parcel yet.
  ['MP', 'registered'],
  // Drop-off at an access point, the access point readying it for UPS, the label printed and applied to the parcel there
  // or by UPS at its pickup (9K, 9D), a pickup scan, the RFID-confirmed collection from the access point or the sender, the
  // parcel on its way to its first UPS facility, and the origin scan there.
  // The adapter reads these as transit after a facility scan or the parcel's delivery leg.
  ['XD', 'accepted'], ['ZO', 'accepted'], ['9K', 'accepted'], ['9D', 'accepted'], ['PU', 'accepted'], ['PC', 'accepted'],
  ['PT', 'accepted'], ['AG', 'accepted'], ['OR', 'accepted'],
  // Facility scans, export and import scans. OC is worded "Arrived at Facility" too, ZT "Package processed" and ZU
  // "Departed UPS Facility". JY is the transfer to the export processing site, after the facility scans at origin.
  // F0 is an "Arrival Scan" while a government agency holds the parcel at import.
  ['ZT', 'in_transit'], ['ZU', 'in_transit'], ['JY', 'in_transit'], ['F0', 'in_transit'],
  // UPS Mail Innovations: the order shipped, the parcel on its way to the Mail Innovations facility and its arrival at
  // a UPS facility, in transit after the last one, the post office's receipt, its destination sort facility's
  // acceptance and its arrival at a USPS facility, a hand-over on the way (DQ, ZZ, XA), the departure for USPS (ZR), and
  // its round.
  ['MQ', 'accepted'], ['MU', 'accepted'], ['ZV', 'in_transit'], ['MY', 'in_transit'], ['2O', 'in_transit'], ['DQ', 'in_transit'],
  ['ZZ', 'in_transit'], ['XA', 'in_transit'], ['ZR', 'in_transit'], ['1A', 'out_for_delivery'],
  // A parcel UPS hands to an international carrier abroad: that carrier's record of the shipment's data (Q0), UPS's
  // receipt of the parcel for processing (ZS), its first scan after the label, and the international carrier's
  // arrival, processing and departure scans on the way (Q2, Q3 and Q4).
  ['Q0', 'registered'], ['ZS', 'accepted'], ['Q2', 'in_transit'], ['Q3', 'in_transit'], ['Q4', 'in_transit'],
  ['AR', 'in_transit'], ['OC', 'in_transit'], ['DP', 'in_transit'], ['DS', 'in_transit'], ['YP', 'in_transit'], ['HL', 'in_transit'],
  ['EP', 'in_transit'], ['IP', 'in_transit'],
  // A location scan, the same minute as a facility's arrival scan (OC) after the label: the parcel at that facility.
  ['LM', 'in_transit'],
  // The warehouse scan of a U.S. facility, after its arrival scan (WH is the one after a hold, a notice), and an address
  // label that came off, replaced.
  ['YT', 'in_transit'], ['4Z', 'in_transit'],
  // A cross-border feed's milestones, in three digits on a parcel from abroad: received into UPS possession at the
  // origin, then its departure, its customs clearance and its confirmed arrival in the destination country.
  ['002', 'accepted'], ['005', 'in_transit'], ['009', 'in_transit'], ['007', 'in_transit'],
  // A notice that the package is on its way, without a facility (DA, and 4F days after the export processing site
  // received it), UPS planning the delivery or forwarding the
  // parcel to its facility in the destination city (I8, and 77 in the same words after an arrival scan), the package
  // in transit while UPS schedules its delivery (SX), its delivery to be rescheduled (02), and a package held at the
  // facility until the shipment's other packages arrive (72, hours after its arrival scan).
  ['DA', 'in_transit'], ['4F', 'in_transit'], ['I8', 'in_transit'], ['77', 'in_transit'], ['SX', 'in_transit'], ['02', 'in_transit'], ['72', 'in_transit'],
  // Delays and new delivery plans: a late flight, a possible delay, a new
  // plan, a delivery a day early, a Saturday delivery requested, a day's delay for weather
  // or for a labor dispute outside UPS, a delivery a business day later than expected, and
  // a delay for events outside UPS's control, one UPS's operating conditions may cause (3C, and UK and 3B with the same
  // wording; 2Y adds a business day's delay), a business day's delay given without a reason (08, C6, 3T), a late UPS trailer's arrival delaying the delivery (17),
  // delays in transit (DU), a package that did not reach the next UPS facility as expected (6E), a delivery
  // rescheduled for holiday closures (AZ), which can end a round without an attempt, a trailer UPS could not
  // dispatch on time (4K, its departure scan next, and 2Z and 9S with a business day's delay), a railroad's mechanical
  // failure delaying the delivery (23), a mechanical failure's delay with the delivery date to follow (CQ), a
  // possible delay for a required x-ray inspection, a security screening rather than customs (G9), a missed
  // transfer time that may delay the package (CL), severe weather ending the round, with a new one the next
  // business day (7W), and severe weather's delay of a business day (PZ).
  ['18', 'in_transit'], ['Q5', 'in_transit'], ['E3', 'in_transit'], ['2U', 'in_transit'], ['RF', 'in_transit'],
  ['DJ', 'in_transit'], ['RY', 'in_transit'], ['8Y', 'in_transit'], ['C5', 'in_transit'], ['3C', 'in_transit'], ['UK', 'in_transit'], ['3B', 'in_transit'], ['2Y', 'in_transit'],
  ['08', 'in_transit'], ['C6', 'in_transit'], ['3T', 'in_transit'], ['17', 'in_transit'], ['DU', 'in_transit'], ['6E', 'in_transit'], ['AZ', 'in_transit'],
  ['4K', 'in_transit'], ['2Z', 'in_transit'], ['9S', 'in_transit'], ['23', 'in_transit'], ['CQ', 'in_transit'], ['G9', 'in_transit'],
  ['CL', 'in_transit'], ['7W', 'in_transit'], ['PZ', 'in_transit'],
  // Address corrections, redirects and receiver requests, including a
  // delivery to an access point that is still pending or only confirmed, and
  // one to the receiver's address instead of the access point, the receiver's request for another day, and the parcel
  // held in the network until that day (MF, and UG, which words that day as the one the receiver requested, after the round
  // it was on). A missort UPS has rerouted (34) goes on too, and so does the parcel once UPS
  // corrected its apartment number (A8). An access point dropped for another attempt at the address (7L) books that
  // attempt: it is not one.
  ['AL', 'in_transit'], ['A8', 'in_transit'], ['HM', 'in_transit'], ['34', 'in_transit'], ['H6', 'in_transit'], ['TB', 'in_transit'], ['VM', 'in_transit'],
  ['O1', 'in_transit'], ['O3', 'in_transit'], ['MF', 'in_transit'], ['UG', 'in_transit'], ['7L', 'in_transit'],
  ['ZA', 'in_transit'], ['ZB', 'in_transit'], ['ZC', 'in_transit'],
  // Ground Saver's hand-off to the post office: moving there, transferred, and
  // received by the post, then by the local office.
  ['ZW', 'in_transit'], ['LX', 'in_transit'], ['YN', 'in_transit'], ['YH', 'in_transit'],
  // Collected back from an access point, or moved off one that is closing.
  ['3P', 'in_transit'], ['6B', 'in_transit'],
  // Prepared for clearance, duties or taxes due, the parcel held until the
  // receiver pays them, the importer's identification number awaited for clearance, a government agency's hold
  // pending its release (ER, and RP and 05 in other words), and the sender's commodity classification
  // awaited for the international documents (XV), a delay for a government agency's hold (E4), and the import licence
  // awaited from the customer for clearance (BJ), as are the information or documents an agency asks for (R4) and the
  // receiver's documentation for personal belongings (SN), and a better description of the goods on the invoice, from the
  // sender or the receiver (BA). Under any of them, the agency's release or the hold resolved
  // moves the parcel on.
  ['Z1', 'customs'], ['7F', 'customs'], ['OQ', 'customs'], ['B5', 'customs'], ['ER', 'customs'], ['XV', 'customs'], ['E4', 'customs'],
  ['BJ', 'customs'], ['BA', 'customs'], ['RP', 'customs'], ['05', 'customs'], ['R4', 'customs'], ['SN', 'customs'],
  // The import charges collected from the receiver at the door instead, seconds after 7F: the parcel
  // goes on, and nothing is asked of the receiver before it moves. Those charges paid or billed: the parcel goes on.
  ['1C', 'in_transit'], ['1D', 'in_transit'],
  // Loaded on the delivery vehicle (OF, and OD before OT), and out for delivery.
  ['OF', 'out_for_delivery'], ['OD', 'out_for_delivery'], ['OT', 'out_for_delivery'],
  // Receiver absent, absent again at the final attempt, business closed, the payment due at the door not
  // received (51, a second attempt the next business day), diverted to an access point after a failed attempt, an
  // access point that could not take the parcel, tried again the next business day (7A), or the receiver missed
  // again at the second attempt, a final one the next business day (KX).
  ['48', 'failed_attempt'], ['49', 'failed_attempt'], ['G3', 'failed_attempt'], ['51', 'failed_attempt'], ['5R', 'failed_attempt'],
  ['7A', 'failed_attempt'], ['KX', 'failed_attempt'],
  // The receiver's or company's name is wrong, the address is incomplete (H5) or its street number wrong (AE), the
  // receiver has moved, the driver needs directions to the address (A9) or security access to it (95), which holds the
  // delivery until UPS has the right name, the full or corrected address, the new address, the directions or the access
  // (A7's later wording, once it has the address, is in transit). So does a receiver missing from the building's directory (AB).
  ['AD', 'exception'], ['H5', 'exception'], ['AE', 'exception'], ['A7', 'exception'], ['A9', 'exception'],
  ['95', 'exception'], ['AB', 'exception'],
  // The receiver refused the parcel, which goes back to the sender: at the door (KR), or saying it was not ordered (KS),
  // whose return UPS then words under KS too.
  ['KR', 'exception'], ['KS', 'exception'],
  // UPS's search for a package it cannot find, opened here the day after a delivered scan: the delivery is in doubt.
  ['UP', 'exception'],
  // The package damaged, between a facility's arrival and its warehouse scan.
  ['45', 'exception'],
  // Part or all of the contents missing, which UPS tells the sender.
  ['AJ', 'exception'],
  // A damage reported on a parcel left with the receiver. After its delivery or return, it is still delivered or returned.
  ['HE', 'exception'],
  // The sender asked UPS to hold the parcel, in the minute of its request to have it back (78): the delivery stops
  // until the sender says otherwise.
  ['T3', 'exception'],
  // Delivered to an access point, held there, and UPS's reminder to collect a parcel it holds
  // before the hold ends: it is returned only if no one collects it.
  ['2Q', 'ready_for_pickup'], ['ZP', 'ready_for_pickup'], ['5G', 'ready_for_pickup'],
  // Held for pickup at a UPS facility at the receiver's request.
  ['S7', 'ready_for_pickup'],
  // Returned to the sender, seen at the destination facility after the receiver asked for the return.
  ['UA', 'returned'],
  // Delivered, including collection from an access point and delivery by the
  // post office after a hand-off.
  ['9E', 'delivered'], ['FS', 'delivered'], ['KB', 'delivered'], ['KD', 'delivered'], ['KE', 'delivered'],
  ['KM', 'delivered'], ['2W', 'delivered'], ['YC', 'delivered'], ['8Q', 'delivered'], ['F4', 'delivered'],
  // The receiver's customs broker assigned, with the release that lets the parcel go on.
  ['Z3', 'in_transit'],
  // The receiver's request for another address, while the parcel is on its way.
  ['UD', 'in_transit'],
]);

/**
 * Duties or taxes due and the parcel held until the receiver pays them, the importer's identification number awaited,
 * and the import licence awaited from the customer.
 */
const ACTION_CODES: ReadonlyMap<string, RecipientAction> = new Map<string, RecipientAction>([
  ['7F', 'duties'], ['OQ', 'duties'], ['B5', 'tax_id'], ['BJ', 'documents'],
  ['R4', 'documents'], ['SN', 'documents'],
  // Published codes: the receiver's tax or customs number, a power of attorney, the details of a temporary import.
  ['RR', 'tax_id'], ['RS', 'tax_id'], ['R7', 'tax_id'], ['XW', 'tax_id'], ['BH', 'documents'], ['SP', 'documents'],
]);

/** What a scan's `actCode` asks the receiver to do, whatever the wording beside it, unless that says the hold is over. */
export function upsRecipientAction(code: string, description = ''): RecipientAction | undefined {
  return HOLD_OVER.test(description.trim()) ? undefined : ACTION_CODES.get(code.trim().toUpperCase());
}

// The receiver's delivery change that sends the parcel back, as UPS words it under ZC: a return set up, not yet made.
// DL says it of a parcel customs holds, between two scans of UF, BA after days without the goods' description, and TI
// on its own, on the parcel and on the label UPS makes for its way back.
const RETURN_SET_UP: ReadonlySet<string> = new Set(['ZC', 'DL', 'BA', 'TI']);
const RETURN_REQUESTED = /\bthe package will be returned to the sender\b/i;
// The final attempt that failed and starts the return, as UPS words it under 49: the return under way, not another attempt.
// UPS words the return it starts after the sender's request under JA the same way, contracted ("We're returning …").
const RETURN_STARTED = /\bwe(?: are|(?:['’]|&#39;)re) returning this package to the sender\b/i;
// The sender's request to have the parcel back, as UPS words it under 78: a return set up, as the receiver's under ZC.
const SENDER_RETURN_REQUESTED = /\bwe(?:['’]|&#39;)?ve received a request from the sender to return the package\b/i;

// The return under way, as UPS words it under UF, days after a clearance that asked for documents.
const RETURN_UNDER_WAY = /\bin the process of returning this package to the sender\b/i;
// The published codes of the way back.
const RETURN_CODES: ReadonlySet<string> = new Set(PUBLISHED_RETURNS.split(' '));

/**
 * Whether a scan starts the parcel's way back to the sender: the receiver's change under ZC, the sender's request under
 * 78, which UPS first lists without a code, the final attempt under 49, the return under JA or UF, the notice of it
 * under DL, BA or TI, or a published code that is one.
 */
export function isUpsReturnStart(code: string | undefined, description = ''): boolean {
  const normalized = (code ?? '').trim().toUpperCase();
  return RETURN_CODES.has(normalized) || (RETURN_SET_UP.has(normalized) && RETURN_REQUESTED.test(description)) || (normalized === 'UF' && RETURN_UNDER_WAY.test(description)) || ((normalized === '49' || normalized === 'JA') && RETURN_STARTED.test(description))
    || ((normalized === '78' || !normalized) && SENDER_RETURN_REQUESTED.test(description));
}

// The parcel on its way to UPS, as UPS words it under DP before its "in transit to a UPS facility" (AG) and origin scans:
// no departure from a UPS facility, so it reads as AG does.
const TO_UPS = /^order processed: in transit to ups\b/i;

// AG's other words, after a round: the delivery address is incomplete, and the delivery waits until UPS has it, as under H5.
const ADDRESS_INCOMPLETE = /\baddress is incomplete\b|\bdue to an incomplete address\b/i;

// UPS's later scan under A7 once it has the moved receiver's new address: the delivery goes on there.
const NEW_ADDRESS = /\bwe will deliver (?:the |this |your )?package to the receiver(?:['’]|&#39;)s new address\b/i;

// XZ and X9 carry several customs steps, so their wording decides. A government agency's release, and a clearance that
// came after the transport it was booked on left, move the parcel on.
const CUSTOMS_MOVED_ON = /^your package (?:has been released by a government agency\.?|was cleared after the scheduled transport departure\b.*)$/i;
// The customer asked UPS to contact them before UPS submits the parcel to customs: held until they are reached.
const CUSTOMS_CONTACT = /^the customer requested ups contact them before submitting to customs\b/i;
// That hold resolved, hours later under X9: the customer was reached and the parcel goes on. C2 words the end of its
// own hold so, a minute after it.
const HOLD_RESOLVED = /^a hold on your package has been resolved\.?$/i;
// A hold over, alone or added to the hold's own sentence ("… Awaiting information from the customer. / A hold on your
// package has been resolved.", or "/ Resolved" alone), and a government agency's release, under a code that otherwise
// holds the parcel at customs.
const HOLD_OVER = /(?:^|\/ )(?:a hold on your package has been )?resolved\.?$/i;
// The documents customs waited for (EU), with the end of that hold added in the same ways.
const DOCUMENTS_RECEIVED = /^customs requires additional information or documents\b.*\/ (?:a hold on your package has been )?resolved\.?$/i;
const AGENCY_RELEASED = /^your package has been released by (?:a|the) government agency\b/i;

// A receiver's request done under VM: the parcel waits at a UPS facility, in S7's words.
const HELD_FOR_PICKUP = /^the package is being held for pickup as the receiver requested\b/i;

// The import facility's parcel whose shipment data did not come ahead of it (C2): held at import until UPS has it.
const IMPORT_UNANNOUNCED = /^your package arrived at import without prior notification\b/i;

// UPS's own correction of a P.O. box it cannot deliver to (A6), a minute after the origin scan: the parcel goes on to
// the updated address.
const PO_BOX_UPDATED = /^ups cannot deliver to p\.o\. boxes\. we(?:['’]|&#39;)ll deliver the package to the updated address\b/i;
// A delay UPS puts down to its own processing error (04), the delivery to be rescheduled: nothing is asked of the
// receiver, and the parcel goes on.
const PROCESSING_DELAY = /^a ups processing error has delayed delivery\b/i;

// UPS's published words for a refusal or a lost label, under codes its scans reuse for an arrival (AR) or a facility (DS).
const REFUSED_OR_UNLABELLED = /\brefused this delivery\b|\baddress label is missing or illegible\b/i;
// The postal code (AL) or apartment number (A8) UPS found wrong and is still trying to get: the delivery waits on it, as under AE.
const ADDRESS_AWAITED = /\b(?:missing|incorrect)\b.*\battempting to update\b/i;
// EU's wait for the customer's documents, told by its second sentence alone: the parcel stays at customs, days of
// warehouse scans long, until UPS has reached them.
const CUSTOMER_TO_BE_REACHED = /^we(?:['’]|&#39;)ll contact the sender or receiver about this delivery\b/i;
// UPS's later scan once it has corrected an address, as it words it under A8: the parcel goes on there.
const ADDRESS_CORRECTED = /\bcorrected the\b.*\bupdated address\b/i;

/** The stage a scan's `actCode` stands for, or undefined when the code is not mapped. */
export function upsActivityStage(code: string, description = ''): Stage | undefined {
  if (isUpsReturnStart(code, description)) return 'exception';
  const normalized = code.trim().toUpperCase();
  if (normalized === 'DP' && TO_UPS.test(description.trim())) return 'accepted';
  if (normalized === 'AG' && ADDRESS_INCOMPLETE.test(description)) return 'exception';
  if (normalized === 'A7' && NEW_ADDRESS.test(description)) return 'in_transit';
  if (normalized === 'A6' && PO_BOX_UPDATED.test(description.trim())) return 'in_transit';
  if (normalized === '04' && PROCESSING_DELAY.test(description.trim())) return 'in_transit';
  if (normalized === 'C2') {
    const text = description.trim();
    if (IMPORT_UNANNOUNCED.test(text)) return 'customs';
    if (HOLD_RESOLVED.test(text)) return 'in_transit';
  }
  if (normalized === 'XZ' || normalized === 'X9') {
    const text = description.trim();
    if (CUSTOMS_MOVED_ON.test(text) || (normalized === 'X9' && HOLD_RESOLVED.test(text))) return 'in_transit';
    return CUSTOMS_CONTACT.test(text) ? 'customs' : undefined;
  }
  if (normalized === 'EU' && DOCUMENTS_RECEIVED.test(description.trim())) return 'in_transit';
  if (normalized === 'EU' && CUSTOMER_TO_BE_REACHED.test(description.trim())) return 'customs';
  if ((normalized === 'AL' || normalized === 'A8') && ADDRESS_AWAITED.test(description)) return 'exception';
  if (normalized === 'VM' && HELD_FOR_PICKUP.test(description.trim())) return 'ready_for_pickup';
  if ((normalized === 'AR' || normalized === 'DS') && REFUSED_OR_UNLABELLED.test(description)) return 'exception';
  const stage = ACTIVITY_STAGES.get(normalized);
  if (stage === 'exception' && ADDRESS_CORRECTED.test(description)) return 'in_transit';
  return stage === 'customs' && (HOLD_OVER.test(description.trim()) || AGENCY_RELEASED.test(description.trim())) ? 'in_transit' : stage;
}

/**
 * Codes of notices that are no scan: the receiver's delivery instructions,
 * under any of their codes, seen while UPS had only the label and between the
 * round out for delivery and the delivery, the warehouse scan, which UPS
 * writes minutes after a customs hold as the held parcel goes into its
 * warehouse, and the record of a UPS Mobile shipment linked to the number (9C),
 * in the second after the drop-off, and the published codes of a call, a claim
 * or a refund. A notice keeps the stage of the scan before it, and the newest
 * other scan decides the parcel's.
 */
const NOTICE_CODES = new Set(['L0', 'L8', 'R3', 'WH', '9C', ...PUBLISHED_NOTES.split(' ')]);

/**
 * Requests the map reads in transit because the parcel goes on after them: an address correction, the receiver's
 * changes of address, access point or delivery, and an upgrade or a Saturday delivery asked for. So is the notice that
 * the package is on its way (DA), which UPS can write a minute after the label, days before its first scan. Before UPS
 * has the parcel they move nothing.
 */
const REQUEST_CODES = new Set(['AL', 'A8', 'H6', 'TB', 'VM', '7L', 'ZA', 'ZB', 'ZC', 'RF', 'UD', 'DA', ...PUBLISHED_REQUESTS.split(' ')]);

/** Whether a scan's `actCode` is a request or such a notice rather than a movement. */
export function isUpsRequest(code: string | undefined): boolean {
  return REQUEST_CODES.has((code ?? '').trim().toUpperCase());
}

/**
 * Facility scans, export and import scans: the parcel at a UPS facility or leaving one. So are the cross-border
 * feed's departure, clearance and arrival.
 */
const FACILITY_CODES = new Set(['AR', 'OC', 'DP', 'DS', 'YP', 'HL', 'EP', 'IP', 'ZT', 'ZU', 'F0', '005', '009', '007']);

/** Whether a scan's `actCode` is a facility, export or import scan. */
export function isUpsFacilityScan(code: string | undefined): boolean {
  return FACILITY_CODES.has((code ?? '').trim().toUpperCase());
}

/** Whether a scan's `actCode` is a notice the stage is not read from. */
export function isUpsNotice(code: string | undefined): boolean {
  return NOTICE_CODES.has((code ?? '').trim().toUpperCase());
}

/**
 * The milestone the rendered page's banner names. Apart from the scans below,
 * it is the only wording the adapter reads without an activity code. Scan
 * wording is otherwise not read without its code: "Arrived at Facility" is
 * both the origin scan and an arrival.
 */
const BANNER_STAGES: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['label created', 'registered'],
  ['on the way', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
  ['delivered', 'delivered'],
]);

/** The stage of the rendered page's banner, or undefined for a milestone it does not name. */
export function upsBannerStage(text: string): Stage | undefined {
  return BANNER_STAGES.get(normalizeStatusWording(text));
}

/**
 * Scans UPS sends with an empty `actCode`, by their whole wording. The
 * clearing agency, UPS's customs broker, notes a parcel it holds for release
 * this way.
 */
const UNCODED_SCAN_STAGES: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['the package is at the clearing agency awaiting final release.', 'customs'],
]);

/** The stage of a scan UPS sent without an activity code, or undefined for wording it does not name. */
export function upsUncodedScanStage(text: string): Stage | undefined {
  if (isUpsReturnStart('', text)) return 'exception';
  return UNCODED_SCAN_STAGES.get(normalizeStatusWording(text));
}

/** What the map says about one scan: by its activity code, or by its wording without one. */
export const statusMap: CarrierStatusMap = {
  // A scan worded for the reader is read as its English (`upsEnglish`).
  stage: (code, wording) => {
    const english = upsEnglish(wording) ?? wording;
    return code ? upsActivityStage(code, english) : upsBannerStage(english) ?? upsUncodedScanStage(english);
  },
  gaps: [
    ...['L0', 'L8', 'R3'].map((code) => ({ code, note: "The receiver's delivery instructions, a notice and no scan: it keeps the stage of the scan before it, and the newest other scan decides the parcel's." })),
    { code: 'WH', note: "A warehouse scan, minutes after a customs hold: the held parcel goes into UPS's warehouse and moves nothing, so it keeps the stage of the scan before it, and the newest other scan decides the parcel's." },
    { code: '9C', note: "The record of a UPS Mobile shipment linked to the tracking number, in the second after the drop-off: data, not a scan, so it keeps the stage of the scan before it, and the newest other scan decides the parcel's." },
    ...PUBLISHED_NOTES.split(' ').map((code) => ({ code, note: 'A call, a message, a claim, a refund or an adjusted bill: it moves nothing, so it keeps the stage of the scan before it.' })),
    ...['VK', '1U'].map((code) => ({ code, note: "A government agency holding the parcel, or releasing it: the code says neither, so the shared rules read the wording, a hold as customs and a release as in transit." })),
    { code: 'DB', note: "UPS preparing the parcel for clearance, or a hold resolved: the code says neither, so the shared rules read the wording, the preparation as customs and the resolved hold as in transit." },
    { code: 'EU', note: "Customs waiting for the customer's documents, or a hold resolved: the code says neither, so the shared rules read the wording, the wait as customs and the resolved hold as in transit." },
  ],
};
