import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { paddedDate } from '../../core/time/fields.js';

/**
 * The tracker's scan sentences in its English locale, mapped whole. The scans
 * carry no code, only a sentence, and every network depot writes the same ones.
 */
export const GLS_ITALY_SCANS: Readonly<Record<string, Stage>> = {
  // The sender booked the shipment and has not handed it over yet.
  'The shipment has been created by the sender, we are waiting for it to be entrusted to us for dispatch to its destination.': 'registered',
  'Shipped from sending Depot. In transit.': 'in_transit',
  'Shipment in transit.': 'in_transit',
  'Arrived at final Depot.': 'in_transit',
  // A delay notice from the receiving depot: the shipment is still on its way to it.
  'The shipment has not yet arrived at the receiving GLS Depot.': 'in_transit',
  'The shipment did not arrive at the receiving GLS Depot.': 'in_transit',
  // The morning scan of the delivery round, before the delivery or the failed attempt.
  'Delivery scheduled during the day.': 'out_for_delivery',
  // The receiving depot books the delivery for the next business day, a day after its area notice: it waits there.
  'Delivery scheduled for first next business day.': 'in_transit',
  'Available for collection at GLS POINT.': 'ready_for_pickup',
  'Delivered.': 'delivered',
  'Parcel not delivered as the consignee was absent, please book redelivery within 3 working days as per instructions provided by email or sms.': 'failed_attempt',
  // Held at the depot until the recipient answers the redelivery link.
  'Not in delivery. Awaiting instructions by link included in received email or sms': 'exception',
  // A shipment sent on to another GLS country gets that country's GLS group sentences. Its
  // receipt from GLS Italy is a handover to GLS after the shipment has left the sending depot,
  // so it is no acceptance: GLS Italy's own first movement is the sending depot's dispatch.
  'The parcel was handed over to GLS.': 'in_transit',
  'The parcel data was entered into the GLS IT system; the parcel was not yet handed over to GLS.': 'registered',
  'Forwarded abroad': 'in_transit',
  'The parcel has left the parcel center.': 'in_transit',
  'The parcel has reached the parcel center.': 'in_transit',
  'The parcel is expected to be delivered during the day.': 'out_for_delivery',
  // The group's collection from the sender, its sorting by hand, and the parcel centre's row for a parcel it keeps.
  'The parcel has been picked up by GLS.': 'accepted',
  'The parcel has reached the parcel center and was sorted manually.': 'in_transit',
  'The parcel is stored in the parcel center.': 'in_transit',
  // Left at a ParcelShop for the recipient, which GLS calls delivered; then the shop hands it to the recipient.
  'The parcel has been delivered at the ParcelShop (see ParcelShop information).': 'ready_for_pickup',
  'Handing over the parcel to the recipient at the GLS ParcelShop.': 'delivered',
  // The group's sentence for a delivery by an electric van, the delivery row itself at its instant: GLS Germany sets it
  // beside a delivery row, but a shipment GLS Italy forwards abroad can have it as its only one.
  'Your parcel was delivered with an electric vehicle.': 'delivered',
};

/**
 * The Italian sentences the English locale sometimes answers with instead, and
 * the English the Italian page's scan has in the English locale.
 */
const GLS_ITALY_ITALIAN: Readonly<Record<string, string>> = {
  "La spedizione e' stata creata dal mittente, attendiamo che ci venga affidata per l'invio a destinazione.":
    'The shipment has been created by the sender, we are waiting for it to be entrusted to us for dispatch to its destination.',
  'Partita dalla sede mittente. In transito.': 'Shipped from sending Depot. In transit.',
  'In transito.': 'Shipment in transit.',
  'Arrivata nella Sede GLS locale.': 'Arrived at final Depot.',
  'Consegna prevista nel corso della giornata odierna.': 'Delivery scheduled during the day.',
  'Consegnata.': 'Delivered.',
  'Destinatario assente al primo passaggio. Prego prenotare la consegna entro 3 giorni lavorativi, seguendo le istruzioni ricevute via mail o sms.':
    'Parcel not delivered as the consignee was absent, please book redelivery within 3 working days as per instructions provided by email or sms.',
  "Spedizione non in consegna. Il destinatario puo' prenotare la riconsegna tramite link presente in email / sms ricevuto":
    'Not in delivery. Awaiting instructions by link included in received email or sms',
};

/**
 * The progress rail's current step, a GLS group code. It has five steps and no
 * room for a failed attempt, a pickup point or a return, so it only stands in
 * when the newest scan's sentence gives no stage.
 */
export const GLS_ITALY_RAIL: Readonly<Record<string, Stage>> = {
  PREADVICE: 'registered',
  INTRANSIT: 'in_transit',
  INWAREHOUSE: 'in_transit',
  INDELIVERY: 'out_for_delivery',
  DELIVERED: 'delivered',
};

// All by `normalizeStatusWording` form. An Italian sentence has its English's stage.
const ENGLISH = new Map(Object.entries(GLS_ITALY_ITALIAN).map(([italian, english]) => [normalizeStatusWording(italian), english]));
const SCANS = new Map(Object.entries(GLS_ITALY_SCANS).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));
for (const [italian, english] of ENGLISH) SCANS.set(italian, SCANS.get(normalizeStatusWording(english))!);

/** The English locale's sentence for an Italian one. */
export function glsItalyEnglish(sentence: string): string | undefined {
  return ENGLISH.get(normalizeStatusWording(sentence));
}

// The day the recipient booked a redelivery for, after a failed attempt: the parcel waits at the
// depot for it, on its way again. GLS writes it in Italian in the English locale too.
const BOOKED = /^consegna prenotata il (\d{2})\/(\d{2})\/(\d{2})\.?$/;

/** The day a redelivery was booked for, `YYYY-MM-DD`, when the sentence books one. */
export function glsItalyBookedDay(sentence: string): string | undefined {
  const match = BOOKED.exec(paddedDate(normalizeStatusWording(sentence)));
  if (!match) return undefined;
  const [year, month, date] = [2000 + Number(match[3]), Number(match[2]), Number(match[1])];
  const day = new Date(Date.UTC(year, month - 1, date));
  return day.getUTCMonth() === month - 1 && day.getUTCDate() === date ? `${year}-${match[2]}-${match[1]}` : undefined;
}

// The receiving depot serves the recipient's area only every few days, so the shipment waits there.
const AREA_SERVED = /^area served in \d{1,3} hours, we will deliver within the next [a-z]+ business days\.?$/;

/** The stage the map gives a sentence, by `normalizeStatusWording` form. */
function mappedStage(wording: string): Stage | undefined {
  return SCANS.get(wording) ?? (BOOKED.test(paddedDate(wording)) || AREA_SERVED.test(wording) ? 'in_transit' : undefined);
}

/** The stage a scan's sentence gives it: the map first, then the shared wording rules. */
export function glsItalyScanStage(sentence: string): ClassifiedWording | null {
  const mapped = mappedStage(normalizeStatusWording(sentence));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(sentence, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The stage the rail's current step gives the shipment, if the map knows it. */
export function glsItalyRailStage(code: string): Stage | undefined {
  return Object.hasOwn(GLS_ITALY_RAIL, code) ? GLS_ITALY_RAIL[code] : undefined;
}

/** The scans carry a sentence and no code. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code ? undefined : mappedStage(wording),
  gaps: [],
};
