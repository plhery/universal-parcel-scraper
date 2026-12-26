/**
 * One scan a carrier's tracker writes as two sentences, read once.
 * Every adapter's and provider's result goes through it before it leaves the package.
 */
import { isRecord } from '../types.js';
import type { CarrierEvent, CarrierResult } from './index.js';
import { clocks } from './registration.js';
import { comparablePlace } from './repeats.js';

/** How far apart a tracker stamps the two sentences of one scan. */
const ONE_SCAN_MS = 60_000;

interface TwoWordings {
  /** The sentence left out. */
  left: RegExp;
  /** The sentence that stays: it says the same, or the same and more. */
  kept: RegExp;
}

/**
 * The sentences trackers write in pairs, seconds apart at one place. Forwarders and universal
 * providers copy both, so the pairs belong to no single adapter. A pair of two steps, such as a
 * parcel received and then sorted, does not belong here even when both always come together.
 */
const TWO_WORDINGS: readonly TwoWordings[] = [
  // Mondial Relay: a parcel taken in at a logistics site is "being processed" there, in the website's three languages.
  { left: /^Colis en cours de traitement sur le site\b/i, kept: /^Prise en charge de votre colis sur notre site logistique\b/i },
  { left: /^Paquete en proceso de tratamiento en el centro\b/i, kept: /^admisi[oó]n en Agencia\b/i },
  { left: /^Encomenda em tratamento nas instala[cç][oõ]es\b/i, kept: /^Aceite na Ag[eê]ncia\b/i },
  // YWE: the facility by its code, which is read as a transit facility (plainWords.ts), then what it is to the parcel.
  { left: /^Parcel received by (?:[A-Z]{3}\d{1,2}|transit facility)\.?$/i, kept: /^Parcel received by (?:destination|local) facility\.?$/i },
  // GLS: the bare step, and the step with where or how it was done.
  { left: /^The parcel has been picked up\.?$/i, kept: /^The parcel has been picked up from the ParcelShop\.?$/i },
  { left: /^The parcel has reached the parcel center\.?$/i, kept: /^The parcel has reached the parcel center and was sorted manually\.?$/i },
  { left: /^Das Paket ist im Paketzentrum eingetroffen\.?$/i, kept: /^Das Paket ist im Paketzentrum eingetroffen; das Paket wurde manuell sortiert\.?$/i },
  { left: /^The parcel has reached the ParcelShop\.?$/i, kept: /^The parcel has been delivered at the ParcelShop \(see ParcelShop information\)\.?$/i },
  // 360Lion: "received" at the sorting centre it arrived at, and the arrival at the last-mile station told as its first scan there.
  { left: /^Recibido\(Ya recibi[oó] el paquete\.\)$/i, kept: /^Arribado DC\(/i },
  { left: /^Arribado DS\(/i, kept: /^Primer escaneo en estaci[oó]n \(DS\)/i },
  // Chronopost: a parcel on its way and late there; one the pickup point took in and holds ready.
  { left: /^Colis en cours d['’]acheminement$/i, kept: /^Colis retard[eé] durant l['’]acheminement\b/i },
  { left: /^Colis r[eé]ceptionn[eé] par le point de retrait\.?$/i, kept: /^Colis mis [aà] disposition au point de retrait$/i },
  // Colis Privé: the arrival at the regional agency, alone and with what comes next.
  { left: /^Votre colis est arriv[eé] sur notre agence r[eé]gionale de distribution\.?$/i, kept: /^Votre colis est arriv[eé] sur notre agence r[eé]gionale de distribution, / },
  // DPD Germany: the parcel left at the retrieval point, alone and with what comes next.
  { left: /^Your parcel has been delivered to the retrieval point$/i, kept: /^Your parcel has been delivered to the retrieval point, it will soon be available\b/i },
  // Poste Italiane, as the lines into Italy copy it.
  { left: /^In transit along Poste Italiane['’]s logistic network\.?$/i, kept: /^First parcel scan along Poste Italiane['’]s logistic network\.?$/i },
  // Česká pošta: on the way, alone and with where to.
  { left: /^The consignment is transported\.?$/i, kept: /^The consignment is being transported to the delivering post office\.?$/i },
  // DHL eCommerce UK: the depot under two names.
  { left: /^Your shipment is at the delivery location\.?$/i, kept: /^Your shipment is at the delivery depot\.?$/i },
  // The sender's data, as Shouwu's and JS Express's lines write its sending and its receipt.
  { left: /^Shipment information submitted\.?$/i, kept: /^Shipment information received\.?$/i },
  { left: /^Processed$/, kept: /^Shipment Data Uploaded$/i },
  // The same data in the other words Shouwu's, JRT's and SXW's lines write beside it, FedEx's in Chinese and in English.
  { left: /^(?:The electronic (?:cargo information|information of the goods) has been received|Parcel (?:data|information) received)\.?$/i, kept: /^Shipment information received\.?$/i },
  { left: /^Electronic notification of order creation received\.?$/i, kept: /^The electronic cargo information has been received\.?$/i },
  { left: /^货件信息已发送给 ?FedEx$/, kept: /^Shipment information sent to FedEx$/i },
  // The same data as JCEX's record tells it, on the order's side and on its own.
  { left: /^The order information has been sent\.?$/i, kept: /^(?:预报订单信息已收到)?Shipment (?:information|order info) received\.?$/i },
  // Yanwen: its data entry at the second of its pickup scan, and the hand-over to the local carrier under two milestones.
  { left: /^Processing information input$/i, kept: /^Yanwen Pickup Scan$/i },
  { left: /^Batch delivery to carrier$/i, kept: /^Pick up by local carrier at destination port$/i },
  // A forwarder's record of the last-mile carrier it booked, as Yanwen copies it: before a number was booked, and with it.
  { left: /^已预报\. ?Tracking number：，Carrier：$/i, kept: /^已预报\. ?Tracking number：[^，]+，Carrier：\S/i },
  // PostNL, as Spring copies it: at the sorting center, and processed there.
  { left: /^The item is at the PostNL sorting center\.?$/i, kept: /^The item is processed at the PostNL sorting center\.?$/i },
  // ePost Global: the parcel shipped, alone and with who carries it on.
  { left: /^Parcel Shipped$/i, kept: /^In transit (?:to|via) \S.*(?:, tracking number| tracking ?#:) +\S+$/i },
  // iMile: a centre that receives the parcel, and the parcel's arrival at it.
  { left: /^(?:【[^【】]+】\s*)?Your order has been received\.?$/i, kept: /^Your order has arrived at \S/i },
  { left: /^Su paquete ha sido recibido en \S/i, kept: /^Su paquete ha llegado a \S/i },
  // YunExpress: the import release under two names, and its line into Canada, whose postal feed repeats the landing and
  // the collection at the terminal.
  { left: /^Clearance processing completed - Import$/i, kept: /^Customs released - Import$/i },
  { left: /^Arrived at destination airport$/i, kept: /^International flight has arrived$/i },
  { left: /^Collected from airport terminal$/i, kept: /^Collected at Cargo Terminal$/i },
  // PostNord: the parcel on its way, and the step that takes it there.
  {
    left: /^The shipment item is under transportation\.?$/i,
    kept: /^(?:The shipment item has (?:been loaded|left the country of the sender)|Your item is being processed at our sorting center)\.?$/i,
  },
];

// A line's own step with its leg in front of it, "In transit to destination country. Flight", beside the step alone.
const LEG_AND_STEP = /^In transit to destination country\. (.+)$/i;

/** Whether `kept` tells the scan `left` tells, by its wording. */
function sameScan(left: string, kept: string): boolean {
  const step = LEG_AND_STEP.exec(left)?.[1];
  return step ? step.toLowerCase() === kept.toLowerCase() : TWO_WORDINGS.some((pair) => pair.left.test(left) && pair.kept.test(kept));
}

const words = (value: unknown): string => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';

/**
 * An answer without the second sentence of a scan its tracker writes as two (`TWO_WORDINGS`). Both
 * need the same stage, clocks at most a minute apart and one place, or one of them without any: the
 * sentence that stays then takes the other's. A sentence whose pair is missing stays, as does one
 * dated by its day alone.
 */
export function withoutSecondWordings(result: CarrierResult): CarrierResult {
  const events: unknown[] = Array.isArray(result.events) ? result.events : [];
  if (events.length < 2) return result;
  const at = clocks(events);
  const scans = events.map((event, index) => {
    const scan = isRecord(event) ? event : {};
    return { index, at: at[index] ?? null, words: words(scan.description), stage: scan.stage, place: comparablePlace(scan.location) };
  }).filter((scan) => scan.at !== null && scan.words);
  const left = new Set<number>();
  const places = new Map<number, string>();
  for (const scan of scans) {
    const kept = scans.find((other) => other !== scan && Math.abs(other.at! - scan.at!) <= ONE_SCAN_MS && other.stage === scan.stage
      && (!other.place || !scan.place || other.place === scan.place) && sameScan(scan.words, other.words));
    if (!kept) continue;
    left.add(scan.index);
    const place = (events[scan.index] as CarrierEvent).location;
    if (!kept.place && scan.place && place) places.set(kept.index, place);
  }
  if (!left.size) return result;
  return { ...result, events: (events as CarrierEvent[]).flatMap((event, index) => left.has(index) ? []
    : [places.has(index) ? { ...event, location: places.get(index)! } : event]) };
}
