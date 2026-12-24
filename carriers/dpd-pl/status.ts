import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { API_LABELS, apiStage, statusMap as dpd } from '../dpd/status.js';

/** The enumeration of DPD's group-wide guest service, asked about a waybill the page has no trace of. */
const GUEST_CODES: ReadonlySet<string> = new Set(Object.keys(API_LABELS));

/**
 * The English tracking page's scan wording, mapped whole. The shared
 * classifier misreads several of these, such as a parcel dispatched for
 * delivery or waiting at a pickup point.
 */
export const DPD_PL_SCANS: Readonly<Record<string, Stage>> = {
  'Registered parcel data, parcel not dispatched yet': 'registered',
  // The sender orders the courier's collection, with the parcel's registration: nothing has moved yet.
  'Collection request created': 'registered',
  // The order passed to the courier who will collect the parcel: still before the collection.
  'Collection request dispatched to Courier': 'registered',
  'Parcel dropped-off in pickup point': 'accepted',
  'Parcel received by DPD depot': 'in_transit',
  'Sent outside Poland': 'in_transit',
  // The parcel handed to the destination's DPD network under a number of its own.
  'Sent outside Poland with new tracking number': 'in_transit',
  // A short hold at a depot, seen before a pickup point run.
  'Parcel stored in depot': 'in_transit',
  'Redirection to other depot': 'in_transit',
  // The new address the recipient gave taken on: the parcel goes on to it, under a new number.
  'Parcel readdressed according to instructions': 'in_transit',
  'Parcel dispatched to be collected by pickup point': 'in_transit',
  'Parcel dispatched to be delivered': 'out_for_delivery',
  // The pickup point or locker received the parcel for the recipient.
  'Parcel collected by pickup point': 'ready_for_pickup',
  // The point's morning count of a parcel it keeps for the recipient, on each day of the wait.
  'Parcel stored in pickup point': 'ready_for_pickup',
  'The Parcel has been placed in the DPD Pickup Station': 'ready_for_pickup',
  'To be collected personally': 'ready_for_pickup',
  'Parcel not delivered - recipient not available': 'failed_attempt',
  'Parcel not delivered - wrong address': 'failed_attempt',
  'Not delivered to pickup point - overloaded': 'failed_attempt',
  // A refusal and a parcel nobody collected in time: delivery stops.
  'Parcel not delivered - recipient resigned': 'exception',
  'Parcel not delivered - refusal': 'exception',
  'Waiting for pickup timeout': 'exception',
  // The return starting: on its way back, not yet with the sender.
  'Return to the sender': 'exception',
  // The parcel goes back to its sender under a new parcel number, and the
  // original parcel's history ends here; the export's return is a parcel sent
  // abroad coming back.
  'Return of an export shipment': 'returned',
  'Parcel return': 'returned',
  'Parcel delivered': 'delivered',
  // The pickup point was closed when the courier came.
  'Not delivered to pickup point - closed': 'failed_attempt',
};

// A courier's collection accepts the parcel from its sender. After an earlier
// acceptance or depot scan, as from the pickup point the sender dropped it at
// or from another country's network, it hands the parcel on.
const COLLECTIONS = ['Parcel collected by courier', 'Parcel collected'];

// Messages to the recipient and a later delivery day agreed with them: no movement, so the parcel keeps its stage.
const NOTICES = ['Mail notification', 'SMS notification', 'Sent notification', 'Later delivery date agreed'];

/**
 * The Polish page's wording, with the English the English page gives the same
 * scan. Each scan is staged by its English. The Polish page tells a scan
 * abroad apart where the English one words it as at home. The Polish of the
 * other English wordings has not been seen.
 */
export const DPD_PL_POLISH: Readonly<Record<string, string>> = {
  'Zarejestrowano dane przesyłki, przesyłka jeszcze nienadana': 'Registered parcel data, parcel not dispatched yet',
  'Nadanie przesyłki w punkcie Pickup': 'Parcel dropped-off in pickup point',
  'Przesyłka odebrana przez Kuriera': 'Parcel collected by courier',
  'Przyjęcie przesyłki w oddziale DPD': 'Parcel received by DPD depot',
  'Przekazano za granicę': 'Sent outside Poland',
  'Przeładunek w sortowni za granicą': 'Parcel received by DPD depot',
  'Przyjęcie przesyłki w oddziale doręczenia za granicą': 'Parcel received by DPD depot',
  'Przesłanie od innego oddziału za granicą': 'Redirection to other depot',
  'Wydanie przesyłki do doręczenia': 'Parcel dispatched to be delivered',
  'Wydanie do doręczenia za granicą': 'Parcel dispatched to be delivered',
  'Przyjęcie przesyłki do punktu Pickup': 'Parcel collected by pickup point',
  'Przesyłka niedoręczona - odbiorca nieobecny': 'Parcel not delivered - recipient not available',
  'Przesyłka niedoręczona - rezygnacja klienta z przesyłki': 'Parcel not delivered - recipient resigned',
  'Przesyłka niedoręczona - błędny adres': 'Parcel not delivered - wrong address',
  'Zwrot przesyłki': 'Parcel return',
  'Zwrot przesyłki exportowej': 'Return of an export shipment',
  'Przesyłka doręczona': 'Parcel delivered',
  'Powiadomienie mail': 'Mail notification',
  'Powiadomienie SMS': 'SMS notification',
  'Wysłano powiadomienie': 'Sent notification',
};

// All by `normalizeStatusWording` form.
const ENGLISH = new Map(Object.entries(DPD_PL_POLISH).map(([polish, english]) => [normalizeStatusWording(polish), normalizeStatusWording(english)]));
const SCANS = new Map(Object.entries(DPD_PL_SCANS).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));
const COLLECTION_KEYS = new Set(COLLECTIONS.map(normalizeStatusWording));
const NOTICE_KEYS = new Set(NOTICES.map(normalizeStatusWording));

/** The English the English page gives a scan the Polish page words so, in `normalizeStatusWording` form. */
export function dpdPlEnglish(wording: string): string | undefined {
  return ENGLISH.get(normalizeStatusWording(wording));
}

/** A wording's key: its `normalizeStatusWording` form up to a colon, after which a line names someone or something. */
const keyOf = (wording: string) => normalizeStatusWording(wording.replace(/\s*:.*$/s, ''));

/** A wording's English, in `normalizeStatusWording` form. */
const english = (wording: string) => {
  const key = keyOf(wording);
  return ENGLISH.get(key) ?? key;
};

const EXPORT = normalizeStatusWording('Sent outside Poland');

/** The scan, English or Polish, that hands the parcel to another country's network. */
export function isDpdPlExport(wording: string): boolean {
  return english(wording) === EXPORT;
}

/** The stage the wording alone, English or Polish, gives a scan, if any. */
export function dpdPlScanStage(wording: string): Stage | undefined {
  return SCANS.get(english(wording));
}

/** A courier's collection, whose stage depends on the scans before it. */
export function isDpdPlCollection(wording: string): boolean {
  return COLLECTION_KEYS.has(english(wording));
}

const RETURN_STARTS = new Set(['Return to the sender', 'Return of an export shipment', 'Parcel return'].map(normalizeStatusWording));

/** A scan that starts the parcel's way back to its sender, after which its moves are the return. */
export function isDpdPlReturnStart(wording: string): boolean {
  return RETURN_STARTS.has(english(wording));
}

const READDRESS = normalizeStatusWording('Parcel readdressed according to instructions');

/** The scan that sends the parcel on to a new address, under a new number. */
export function isDpdPlReaddress(wording: string): boolean {
  return english(wording) === READDRESS;
}

const DEPOT = normalizeStatusWording('Parcel received by DPD depot');
const POINT_INTAKE = normalizeStatusWording('Parcel collected by pickup point');

/**
 * A pickup point's intake between two depot scans: the parcel passes through the point on its route. One that waits
 * there for its recipient is dispatched to the point first, and leaves it by a delivery, a timeout or a return.
 */
export function isDpdPlPointPassage(wording: string, before: string | undefined, after: string | undefined): boolean {
  return english(wording) === POINT_INTAKE && [before, after].every(other => other !== undefined && english(other) === DEPOT);
}

const POINT_SCANS = new Set(['Parcel collected by pickup point', 'Waiting for pickup timeout'].map(normalizeStatusWording));

/** A pickup point's intake of a parcel, or the end of its wait there. */
export function isDpdPlPointScan(wording: string): boolean {
  return POINT_SCANS.has(english(wording));
}

export function isDpdPlNotice(wording: string): boolean {
  return NOTICE_KEYS.has(english(wording));
}

// Sentences no other carrier writes: the parcel announced, and a depot taking it in.
const OWN_WORDS = new Set(['Registered parcel data, parcel not dispatched yet', 'Parcel received by DPD depot'].map(normalizeStatusWording));

/** Whether a forwarder's history relays DPD Poland's scans: one of them is in DPD Poland's own words. */
export function relaysDpdPl(wordings: readonly string[]): boolean {
  return wordings.some((wording) => OWN_WORDS.has(english(wording)));
}

/** Whether a wording is one DPD Poland gives its scans, a movement, a collection or a notice. */
export function isDpdPlWording(wording: string): boolean {
  return dpdPlScanStage(wording) !== undefined || isDpdPlCollection(wording) || isDpdPlNotice(wording);
}

/**
 * What the map says about one scan. The page's scans carry wording only. A
 * collection's stage depends on the scans before it, so the map does not know
 * it from its wording; notices are left without a stage on purpose. The group's
 * guest service codes its milestones, which DPD's map reads, leaving the same
 * ones unmapped on purpose.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code
    ? (GUEST_CODES.has(code) ? apiStage(code) ?? undefined : undefined)
    : SCANS.get(english(wording)),
  gaps: [
    ...[...NOTICE_KEYS, ...ENGLISH.keys()].filter(wording => isDpdPlNotice(wording)).map(wording => ({
      wording, note: 'A message to the recipient, or a later delivery day agreed with them, not a movement: the parcel keeps the stage it had.',
    })),
    ...dpd.gaps.filter(gap => gap.code !== undefined && GUEST_CODES.has(gap.code)),
  ],
};
