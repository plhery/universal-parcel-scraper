/**
 * DPD Switzerland status vocabulary.
 *
 * Three sources have to agree here. The myDPD guest API answers with a
 * `parcelHistory[].description` / `status.description` enumeration
 * (`DELIVERED`, `AVAILABLE_FOR_COLLECTION`, ...), which is the reliable key. A
 * verified-postcode lookup adds `parcelEvents[].eventType` scan codes (`DEY`,
 * `DLO`, ...). The rendered consignee page has no codes at all, only
 * translated prose, so the page fallback is classified by wording in four
 * languages.
 *
 * Only the values whose meaning is unambiguous receive an explicit stage.
 * `PARCEL_HANDED`, `IN_TRANSIT` and `AT_DELIVERY_CENTER` deliberately yield no
 * stage: they move the result status to `in_transit` but leave the event
 * unmapped so the sync's classifier records the wording for review instead of
 * this map inventing a milestone. Scan codes are mapped where a live lookup
 * paired them with an enumeration value, or where DPD's own label names one
 * movement inside its network (see `scanStage`). `statusMap` lists the codes
 * and labels left unmapped on purpose.
 *
 * Provenance: the enumeration, the scan codes and their English labels are
 * what the myDPD guest API returns for Swiss consignee lookups; the wording
 * lists come from the public tracking page in en/de/fr/it.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import type { Stage } from '../../core/status/index.js';
import { deliveryForecastRemainder } from '../../core/status/language.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** English labels for the guest API enumeration, used when the API sends no translation. */
export const API_LABELS: Record<string, string> = {
  ORDER_CREATED: 'Order created',
  PARCEL_HANDED: 'Parcel handed to DPD',
  IN_TRANSIT: 'Your parcel is on its way',
  AT_DELIVERY_CENTER: 'At delivery center',
  RETURN_TO_SENDER: 'Return to sender',
  PARCEL_OUT_FOR_DELIVERY: 'Parcel out for delivery',
  AVAILABLE_FOR_COLLECTION: 'Ready for collection',
  UNSUCCESSFUL_DELIVERY_ATTEMPT: 'Unsuccessful delivery attempt',
  DELIVERED: 'Delivered',
  OTHER: 'Other tracking update',
};

/** Wording classifier for the rendered page, which carries no status codes. */
export function wordingStatus(text: string, hasEvents: boolean): CarrierStatus {
  // A delivery notice ("will be delivered on Tuesday") is not a delivery.
  const value = (deliveryForecastRemainder(text) ?? text).toLocaleLowerCase('en-US');
  if (['failed', 'not delivered', 'unable', 'problem', 'retour', 'returned']
    .some((term) => value.includes(term))) return 'exception';
  if (['delivered', 'zugestellt', 'livré', 'consegnato']
    .some((term) => value.includes(term))) return 'delivered';
  if (['out for delivery', 'delivery today', 'in zustellung', 'en cours de livraison']
    .some((term) => value.includes(term))) return 'out_for_delivery';
  if (hasEvents || ['handed to dpd', 'on its way', 'arrived', 'depot', 'network']
    .some((term) => value.includes(term))) return 'in_transit';
  if (['data received', 'information received', 'announced', 'übergeben']
    .some((term) => value.includes(term))) return 'pending';
  return 'unknown';
}

/** The result status for a guest API enumeration value, falling back to the wording. */
export function apiStatus(description: unknown, statusText: string, hasEvents: boolean): CarrierStatus {
  const key = typeof description === 'string' ? description.trim().toUpperCase() : '';
  if (key === 'DELIVERED') return 'delivered';
  if (['PARCEL_OUT_FOR_DELIVERY', 'AVAILABLE_FOR_COLLECTION'].includes(key)) {
    return 'out_for_delivery';
  }
  if (key === 'RETURN_TO_SENDER') return 'exception';
  // A failed attempt is a retry.
  if (key === 'UNSUCCESSFUL_DELIVERY_ATTEMPT') return 'in_transit';
  if (key === 'ORDER_CREATED') return 'pending';
  if (['PARCEL_HANDED', 'IN_TRANSIT', 'AT_DELIVERY_CENTER'].includes(key)) return 'in_transit';
  return wordingStatus(statusText, hasEvents);
}

/**
 * Whether a guest API enumeration value says that DPD takes the parcel back to its sender. It says so from the start of
 * the way back to its end, so the parcel is `returned` only once a delivery follows.
 */
export function startsReturn(description: unknown): boolean {
  return typeof description === 'string' && description.trim().toUpperCase() === 'RETURN_TO_SENDER';
}

/** The stage for a guest API enumeration value, or null when the value is not mapped. */
export function apiStage(description: unknown): Stage | null {
  const key = typeof description === 'string' ? description.trim().toUpperCase() : '';
  if (key === 'AVAILABLE_FOR_COLLECTION') return 'ready_for_pickup';
  if (key === 'PARCEL_OUT_FOR_DELIVERY') return 'out_for_delivery';
  if (startsReturn(description)) return 'exception';
  if (key === 'UNSUCCESSFUL_DELIVERY_ATTEMPT') return 'failed_attempt';
  if (key === 'ORDER_CREATED') return 'registered';
  if (key === 'DELIVERED') return 'delivered';
  return null;
}

/**
 * `parcelEvents[].eventType` scan codes. On 2026-09-26 a verified lookup
 * listed ORI, DLI, DLO and DEY at the same wall clock as the `parcelHistory`
 * enumeration named beside them. CCO has no twin; it ends customs clearance.
 * HUI, HUS, DLS and DLQ are the hub and delivery-depot scans a verified
 * domestic history lists between ORI and DLO, each labelled with one movement.
 * A Belgian history to Ireland adds HUO as the parcel leaves the hub.
 * A German history adds SPX before the line haul, the failed rounds DEX and DLR,
 * DLW at the instant of AT_DELIVERY_CENTER when the delivery depot holds the parcel,
 * and the pickup-point scans: DEHD and DEHDY when the parcel reaches
 * the point, DODEI (twin AVAILABLE_FOR_COLLECTION) and the notice DOMSDLO when
 * it waits there, DODEY (twin DELIVERED) when the recipient collects it.
 * CRY confirms the collection the sender booked, before the driver comes for the parcel.
 * PKE schedules that collection, hours before PKY: read by its wording it moved the parcel, and the pickup after it was no acceptance.
 * PKO says the driver will collect the parcel soon. After the sender's hand-in at a pickup point the parcel waits
 * there for the driver, and the adapter keeps the stage it had.
 * CNA is DPD receiving the sender's parcel data, with the order data and before the parcel moves.
 * PKY is the driver collecting the parcel from its sender, before ENA's data
 * exchange ends and the parcel reaches the origin depot. A German parcel the
 * sender left at a pickup point opens with CNP, DPD receiving its label data,
 * then DOPKY for the hand-in at the point, DODEH when the driver collects it
 * there with PKYD beside it, and ORS, worded like HUS, as the origin depot sends it on. A PKY after
 * DODEH is the same collection and the adapter reads it as transit.
 * LHI, worded like IN_TRANSIT, comes between the hub and the delivery depot, and LHS after it, worded so too;
 * DEXD is a round that ended at a pickup point with no space for the parcel.
 * ORI ("Origin depot - In") stays unmapped like its twin PARCEL_HANDED: the
 * result stage then comes from the same wording as the scan's, and an import
 * that cleared customs does not step back to accepted. Only before anything
 * moved the parcel does the adapter read it as DPD taking the parcel over.
 * Other codes stay unmapped.
 */
const SCAN_STAGES: Readonly<Record<string, Stage>> = {
  CNP: 'registered', // "We received your labelling information", before the parcel moves
  CNA: 'registered', // "We received your parcel data", the sender's data, before the parcel moves
  CRY: 'registered', // "Your collection request has been confirmed": booked, the parcel not yet with DPD
  PKE: 'registered', // "The collection of your parcel has been scheduled": a day set for the driver, the parcel not yet with DPD
  PKO: 'registered', // "Your parcel will be collected soon": the driver's collection to come, the parcel not yet with DPD
  PKY: 'accepted', // "We have collected your parcel", the pickup from the sender
  DOPKY: 'accepted', // "Your parcel has been dropped off in the retrieval point", the sender's hand-in
  DODEH: 'in_transit', // "Your parcel has been collected by the driver from the retrieval point"
  PKYD: 'in_transit', // "Your parcel has been collected from the retrieval point", beside DODEH
  ORS: 'in_transit', // "Your parcel is ready to be transported to our next premises"
  CCO: 'in_transit', // "Customs - Out"
  SPX: 'in_transit', // "Your parcel is on our premises, it will soon be on its way"
  SPW: 'in_transit', // "Your parcel is on our premises", at a hub after HUS
  HUI: 'in_transit', // "Your parcel arrived at our hub"
  HUO: 'in_transit', // "Your parcel left our hub"
  HUS: 'in_transit', // "Your parcel is ready to be transported to our next premises"
  HUL: 'in_transit', // "Your parcel is ready to leave our hub"
  ORL: 'in_transit', // "Your parcel is ready to be transported to our next premises", at the origin depot
  LHI: 'in_transit', // "Your parcel is on its way", between the hub and the delivery depot
  LHS: 'in_transit', // "Your parcel is on its way", after LHI on the same premises
  DLI: 'in_transit', // "Destination depot - Inbound", twin AT_DELIVERY_CENTER
  DLS: 'in_transit', // "Your parcel has been sorted and is ready for delivery"
  DLX: 'in_transit', // "Your parcel is being temporarily held at our hub due to force majeure, it will soon be on its way"
  DLQ: 'in_transit', // "Your parcel is at our delivery depot, it will soon be on its way"
  DLO: 'out_for_delivery', // "Destination depot - Out for delivery", twin PARCEL_OUT_FOR_DELIVERY
  DEX: 'failed_attempt', // "We couldn't deliver your parcel, it will soon be available at a retrieval point"
  DEXD: 'failed_attempt', // "There was an issue to drop off your parcel due to a lack of space in the retrieval point"
  DLR: 'failed_attempt', // "We couldn't deliver your parcel and had to return it to the depot"
  DLW: 'in_transit', // "Your parcel is being held at our delivery depot, you weren't there for delivery", twin AT_DELIVERY_CENTER
  DEHD: 'ready_for_pickup', // "Your parcel has been delivered to the retrieval point, it will soon be available for collection"
  DEHDY: 'ready_for_pickup', // "Your parcel has been delivered to the retrieval point"
  DODEI: 'ready_for_pickup', // "Your parcel is available at the retrieval point", twin AVAILABLE_FOR_COLLECTION
  DOMSDLO: 'ready_for_pickup', // The same wording as DODEI, sent as a notice without a place
  DEY: 'delivered', // "Delivery - Delivered", twin DELIVERED
  DODEY: 'delivered', // "You have collected your parcel", twin DELIVERED
};

/** The stage for a guest API scan code, or null when the code is not mapped. */
export function scanStage(code: string): Stage | null {
  return Object.hasOwn(SCAN_STAGES, code) ? SCAN_STAGES[code]! : null;
}

// DEX and DLR worded as the recipient's instruction: the parcel taken off the round, then back at the depot, for the
// day or place the recipient asked for, minutes after DPD received the instruction (MIA, MII) and before the window
// DPD had emailed. DLW worded so holds the parcel at the depot, beside AT_DELIVERY_CENTER, to go on to the retrieval
// point the recipient chose, or for the day they asked for. No door was tried, so the parcel waits for its next round.
const INSTRUCTED: ReadonlySet<string> = new Set(([
  ['DEX', 'Your delivery has been scheduled according to your instructions'],
  ['DLR', 'Your delivery was rescheduled according to your instructions'],
  ['DLW', 'Your parcel will be delivered to a retrieval point according to your instructions'],
  ['DLW', 'Your delivery has been scheduled according to your instructions'],
] as const).map(([code, wording]) => `${code} ${normalizeStatusWording(wording)}`));

// SPX is the parcel on DPD's premises before the line haul. Worded so, minutes after the hub took it in, it is stopped
// there: its size, weight or packing is not what DPD carries.
const NOT_TO_STANDARDS = normalizeStatusWording('There is an issue with your parcel, it does not conform to our standards');

/** Whether a scan takes the parcel off its round, or holds it, for the recipient's own instruction. */
export const isInstructedScan = (code: string, wording: string): boolean => INSTRUCTED.has(`${code} ${normalizeStatusWording(wording)}`);

// DLW holds the parcel at the delivery depot, and so worded it names why: nobody there, or closed premises. With nobody
// there DPD's own status is AT_DELIVERY_CENTER, not UNSUCCESSFUL_DELIVERY_ATTEMPT, and no round comes before the scan.
const HELD_AT_DEPOT = /^your parcel is being held at our delivery depot\b/;

/** Whether a scan takes the parcel back to the depot, or holds it there: after a missed round, the end of that round. */
export const isBackAtDepot = (code: string, wording: string): boolean => code === 'DLR'
  || (code === 'DLW' && HELD_AT_DEPOT.test(normalizeStatusWording(wording)));

/** The stage for a guest API scan code read with its wording, or null when the code is not mapped. */
export function wordedScanStage(code: string, wording: string): Stage | null {
  if (code === 'SPX' && normalizeStatusWording(wording) === NOT_TO_STANDARDS) return 'exception';
  if (isInstructedScan(code, wording)) return 'in_transit';
  return scanStage(code);
}

/**
 * "Delivery - Proof of delivery": DPD filing the proof minutes after DEY,
 * with no place. Paperwork, not a movement of the parcel.
 */
export const PROOF_OF_DELIVERY_SCAN = 'DEYY';

/**
 * Notices that would move the parcel: MSDLX, DPD failing to send the delivery
 * details, reads as a failed round, DOMSDLX, DPD failing to send the notice that
 * the parcel is available at a pickup point, as waiting there, though it comes
 * between the sender's hand-in at the point and the driver's collection too,
 * DOMSDLY, that notice sent, minutes after DODEI and worded as it, as waiting there too,
 * and the others as in transit to an app that takes such a scan as news that the parcel moves. ENA, ENV, ENZ and DLE are a data
 * exchange inside DPD's systems, worded alike; SPE a delivery estimate or a changed delivery day; MSDLO
 * the notice DPD emailed for the delivery round and MSDLA the recipient's receipt of those delivery details, minutes
 * later; MSO a notification DPD sent the
 * recipient; MIDLI and MII the recipient's delivery instruction and MIA its
 * receipt, which can come while DPD has only the label; OTHER the guest API's
 * catch-all. Each keeps the stage of the scan before it.
 */
export const NOTICE_SCANS: ReadonlySet<string> = new Set(['MSDLX', 'DOMSDLX', 'DOMSDLY', 'ENA', 'ENV', 'ENZ', 'DLE', 'SPE', 'MSDLO', 'MSDLA', 'MSO', 'MIDLI', 'MII', 'MIA', 'OTHER']);

const MOVES_WITHOUT_MILESTONE = "DPD's map leaves it unmapped on purpose: it moves the parcel in transit without a milestone of its own.";

/**
 * The guest API's labels for the values DPD's map leaves unmapped on purpose. The parcel app copies a parcel's
 * newest status as an undated headline without its code, so the maps of the networks that read the guest API
 * leave the labels unmapped too.
 */
export const GUEST_LABEL_GAPS = [
  { wording: 'parcel handed to dpd', note: "The label of PARCEL_HANDED, which DPD's map leaves unmapped on purpose." },
  { wording: 'your parcel is on its way', note: "The label of IN_TRANSIT, which DPD's map leaves unmapped on purpose." },
  { wording: 'at delivery center', note: "The label of AT_DELIVERY_CENTER, which DPD's map leaves unmapped on purpose." },
] as const;

// ORDER_CREATED's label, which a universal provider copies without the value.
const ORDER_LABEL = normalizeStatusWording(API_LABELS.ORDER_CREATED!);

/**
 * What the map says about one scan. A scan code or an enumeration value is all
 * it reads, but for the label of the order's creation: the rendered page's
 * prose has no code and gets no stage here, and a code staged by its
 * enumeration twin depends on the reply, so it is not answered by the code
 * alone.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? wordedScanStage(code, wording) ?? apiStage(code) : normalizeStatusWording(wording) === ORDER_LABEL ? 'registered' : null) ?? undefined,
  gaps: [
    { code: 'PARCEL_HANDED', note: MOVES_WITHOUT_MILESTONE },
    { code: 'IN_TRANSIT', note: MOVES_WITHOUT_MILESTONE },
    { code: 'AT_DELIVERY_CENTER', note: MOVES_WITHOUT_MILESTONE },
    { code: 'ORI', note: "DPD's map leaves it unmapped on purpose, like its twin PARCEL_HANDED, so an import that cleared customs does not step back to accepted. The adapter reads it as accepted only before anything moved the parcel." },
    ...GUEST_LABEL_GAPS,
    { wording: 'at delivery centre', note: "The label of AT_DELIVERY_CENTER as DPD's rendered pages spell it, which DPD's map leaves unmapped on purpose." },
    { code: 'SPL', note: "Worded like IN_TRANSIT and seen on both sides of the origin depot, so its code alone does not tell where the parcel is. The adapter reads it as in transit right after the origin depot's inbound scan, the parcel leaving that depot." },
    { code: 'OTHER', note: "The guest API's catch-all, which names no movement: the parcel keeps the stage it had." },
    { code: 'SPE', note: 'A delivery estimate or a changed delivery day, not a scan: the parcel keeps the stage it had.' },
    { code: 'MSDLO', note: 'The notice DPD emailed for the delivery round, not a scan: the parcel keeps the stage it had.' },
    { code: 'MSDLA', note: "The recipient's receipt of the delivery details DPD sent, not a scan: the parcel keeps the stage it had." },
    { code: 'MSDLX', note: 'DPD failing to send the delivery details, not a scan: the parcel keeps the stage it had.' },
    { code: 'DOMSDLX', note: 'DPD failing to send the notice that the parcel is available at a pickup point, not a scan: the parcel keeps the stage it had.' },
    { code: 'DOMSDLY', note: "DPD's notice that the parcel is available at a pickup point, sent without a place, not a scan: the parcel keeps the stage it had." },
    { code: 'MSO', note: 'A notification DPD sent the recipient, not a scan: the parcel keeps the stage it had.' },
    { code: 'MIDLI', note: "The recipient's delivery instruction, not a scan: the parcel keeps the stage it had." },
    { code: 'MIA', note: "The receipt of the recipient's delivery instruction, not a scan: the parcel keeps the stage it had." },
    { code: 'MII', note: "The recipient's delivery instruction, as MIDLI words it, not a scan: the parcel keeps the stage it had." },
    { wording: 'your parcel will be delivered to a safe place according to your instructions', note: "The label of MII and MIDLI, the recipient's delivery instruction: the parcel keeps the stage it had." },
    { wording: 'we received your delivery instructions', note: "The label of MIA, the receipt of the recipient's delivery instruction: the parcel keeps the stage it had." },
    { code: 'ENA', note: "A data exchange inside DPD's systems before the parcel reaches the origin depot, not a scan: the parcel keeps the stage it had." },
    { code: 'ENV', note: "ENA's data exchange inside DPD's systems under another code, worded alike, not a scan: the parcel keeps the stage it had." },
    { code: 'ENZ', note: "ENA's data exchange inside DPD's systems under a third code, worded alike, not a scan: the parcel keeps the stage it had." },
    { code: 'DLE', note: "ENA's data exchange inside DPD's systems under a fourth code, worded alike, not a scan: the parcel keeps the stage it had." },
    { code: 'DEYY', note: 'The proof of delivery, paperwork after the delivery scan: dropped beside it, delivered alone only when the enumeration says so.' },
    { code: 'DODEYY', note: 'The proof of delivery after a collection from a pickup point, read like DEYY.' },
  ],
};
