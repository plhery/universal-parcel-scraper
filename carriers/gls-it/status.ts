import { windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay } from '../../core/time/index.js';
import { workingDayAfter } from '../../core/time/workingDays.js';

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
  // The receiving depot agrees a delivery day with the recipient, hours after the round's morning scan: the parcel waits
  // there for that day.
  'Delivery date agreed with recipient.': 'in_transit',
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
  'The parcel has been delivered.': 'delivered',
  // The receiving depot books the delivery for its next round, after its arrival scan: the parcel waits there.
  'Delivery is expected on the first available business day.': 'in_transit',
  // The round's driver found the address wrong; the depot then holds the parcel until the sender gives instructions.
  'Incorrect address, please contact sender to schedule redelivery.': 'failed_attempt',
  'Shipment in storage at GLS Depot, we are awaiting instructions. Please contact sender to schedule redelivery.': 'exception',
  // The depot sent the shipment back under a new number: this one's scans end there.
  'We returned the shipment to the sender, please contact sender.': 'returned',
};

/**
 * Each sentence of the English locale beside the Italian locale's sentence for the same scan. Either locale sometimes
 * answers with the other's sentences. The group's departure from a parcel centre has the sending depot's Italian
 * sentence, so that Italian sentence reads as the sending depot's English one, listed first.
 */
const GLS_ITALY_LOCALES: readonly (readonly [english: string, italian: string])[] = [
  ['The shipment has been created by the sender, we are waiting for it to be entrusted to us for dispatch to its destination.',
    "La spedizione e' stata creata dal mittente, attendiamo che ci venga affidata per l'invio a destinazione."],
  ['Shipped from sending Depot. In transit.', 'Partita dalla sede mittente. In transito.'],
  ['Shipment in transit.', 'In transito.'],
  ['Arrived at final Depot.', 'Arrivata nella Sede GLS locale.'],
  ['The shipment has not yet arrived at the receiving GLS Depot.', "La spedizione non e' ancora arrivata presso la sede GLS destinataria."],
  ['The shipment did not arrive at the receiving GLS Depot.', "La spedizione non e' arrivata presso la sede GLS destinataria."],
  ['Delivery scheduled during the day.', 'Consegna prevista nel corso della giornata odierna.'],
  ['Delivery scheduled for first next business day.', 'Consegna prevista per il giorno lavorativo successivo.'],
  ['Delivery is expected on the first available business day.', "La consegna e' prevista nel primo giorno lavorativo disponibile."],
  ['Delivery date agreed with recipient.', 'Consegna concordata con il destinatario.'],
  ['Available for collection at GLS POINT.', 'Disponibile per il ritiro presso GLS POINT.'],
  ['Delivered.', 'Consegnata.'],
  ['Parcel not delivered as the consignee was absent, please book redelivery within 3 working days as per instructions provided by email or sms.',
    'Destinatario assente al primo passaggio. Prego prenotare la consegna entro 3 giorni lavorativi, seguendo le istruzioni ricevute via mail o sms.'],
  ['Not in delivery. Awaiting instructions by link included in received email or sms',
    "Spedizione non in consegna. Il destinatario puo' prenotare la riconsegna tramite link presente in email / sms ricevuto"],
  ['Incorrect address, please contact sender to schedule redelivery.',
    'Indirizzo errato, ti invitiamo a contattare il mittente per programmare la riconsegna.'],
  ['Shipment in storage at GLS Depot, we are awaiting instructions. Please contact sender to schedule redelivery.',
    'Spedizione in giacenza presso la sede GLS, siamo in attesa di istruzioni. Ti invitiamo a contattare il mittente per programmare la riconsegna.'],
  ['We returned the shipment to the sender, please contact sender.',
    'Abbiamo restituito la spedizione al mittente, ti invitiamo a contattare il mittente.'],
  // The GLS group's sentences for a shipment sent on to another GLS country. The electric delivery has no Italian.
  ['The parcel data was entered into the GLS IT system; the parcel was not yet handed over to GLS.', 'Spedizione creata, non ancora affidata a GLS'],
  ['The parcel was handed over to GLS.', 'Spedizione affidata a GLS'],
  ['The parcel has been picked up by GLS.', 'Spedizione ritirata da GLS'],
  ['Forwarded abroad', "Inoltrata all'estero"],
  ['The parcel has left the parcel center.', 'Partita dalla sede mittente. In transito.'],
  ['The parcel has reached the parcel center.', 'Spedizione arrivata nella sede GLS locale'],
  ['The parcel has reached the parcel center and was sorted manually.', 'Spedizione arrivata nella sede GLS locale, gestita manualmente'],
  ['The parcel is stored in the parcel center.', 'Spedizione ferma'],
  ['The parcel is expected to be delivered during the day.', 'Consegna prevista nel corso della giornata odierna'],
  // "Delivered at the parcel shop" is the shop receiving it for the recipient, not the delivery.
  ['The parcel has been delivered at the ParcelShop (see ParcelShop information).', 'Spedizione consegnata al parcel shop'],
  ['Handing over the parcel to the recipient at the GLS ParcelShop.', 'Consegna della spedizione al destinatario presso un GLS Shop.'],
  ['The parcel has been delivered.', 'Spedizione consegnata'],
];

/**
 * The sentences Postal Ninja relays under GLS Italy's name in its own English for the Italian ones, and the English
 * locale's sentence each one is: the round's "Consegna prevista nel corso della giornata odierna." comes as "Delivery
 * expected today".
 */
const GLS_ITALY_RELAYED: Readonly<Record<string, string>> = {
  'Delivery expected today': 'Delivery scheduled during the day.',
  'The shipment was created by the sender, we are waiting for it to be entrusted to us for sending to its destination':
    'The shipment has been created by the sender, we are waiting for it to be entrusted to us for dispatch to its destination.',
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

// All by `normalizeStatusWording` form. An Italian sentence has its English's stage; the first English listed for one stands for it.
const ENGLISH = new Map<string, string>();
const ITALIAN = new Map<string, string>();
for (const [english, italian] of GLS_ITALY_LOCALES) {
  if (!ENGLISH.has(normalizeStatusWording(italian))) ENGLISH.set(normalizeStatusWording(italian), english);
  ITALIAN.set(normalizeStatusWording(english), italian);
}
const SCANS = new Map(Object.entries(GLS_ITALY_SCANS).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));
for (const [italian, english] of ENGLISH) SCANS.set(italian, SCANS.get(normalizeStatusWording(english))!);
// A relayed sentence has its English's stage too.
for (const [relayed, english] of Object.entries(GLS_ITALY_RELAYED)) SCANS.set(normalizeStatusWording(relayed), SCANS.get(normalizeStatusWording(english))!);

/** The locales the tracker answers in. */
export type GLSItalyLocale = 'en' | 'it';

/** The English locale's sentence for an Italian one. */
export function glsItalyEnglish(sentence: string): string | undefined {
  return ENGLISH.get(normalizeStatusWording(sentence));
}

/** The Italian locale's sentence for an English one. */
export function glsItalyItalian(sentence: string): string | undefined {
  return ITALIAN.get(normalizeStatusWording(sentence));
}

/**
 * A scan's sentence in the locale asked for, when the other locale's sentence came instead. The Italian locale marks a
 * group sentence it has no Italian for with `#` before the English, which is dropped.
 */
export function glsItalySentence(sentence: string, locale: GLSItalyLocale): string {
  const text = sentence.replace(/^#(?=\p{L})/u, '');
  return (locale === 'it' ? glsItalyItalian(text) : glsItalyEnglish(text)) ?? text;
}

// The day the recipient booked a redelivery for, after a failed attempt: the parcel waits at the
// depot for it, on its way again. GLS writes it in Italian in the English locale too.
const BOOKED = /^consegna prenotata il (\d{2})\/(\d{2})\/(\d{2})\.?$/;

/** The day a redelivery was booked for, `YYYY-MM-DD`, when the sentence books one. */
function glsItalyBookedDay(sentence: string): string | undefined {
  const match = BOOKED.exec(paddedDate(normalizeStatusWording(sentence)));
  if (!match) return undefined;
  const [year, month, date] = [2000 + Number(match[3]), Number(match[2]), Number(match[1])];
  const day = new Date(Date.UTC(year, month - 1, date));
  return day.getUTCMonth() === month - 1 && day.getUTCDate() === date ? `${year}-${match[2]}-${match[1]}` : undefined;
}

// The receiving depot serves the recipient's area only every few days, so the shipment waits there.
const AREA_SERVED = /^(?:area served in \d{1,3} hours, we will deliver within the next ([a-z]+) business days|zona servita in \d{1,3} ore, effettueremo la consegna entro i prossimi ([a-z]+) giorni lavorativi)\.?$/;
const NEXT_BUSINESS_DAY = /^(?:delivery scheduled for first next business day|consegna prevista per il giorno lavorativo successivo)\.?$/;
const COUNTS: Readonly<Record<string, number>> = { two: 2, due: 2, three: 3, tre: 3, four: 4, quattro: 4, five: 5, cinque: 5 };

/** The delivery a scan's sentence plans, counted from the scan's own day: a booked day, the next business day, or the next few. */
export function glsItalyPlannedDelivery(sentence: string, scanned: string): WindowEstimate {
  const wording = normalizeStatusWording(sentence);
  const booked = glsItalyBookedDay(sentence);
  if (booked) return windowEstimate(booked, booked);
  if (NEXT_BUSINESS_DAY.test(wording)) return { expected_delivery: workingDayAfter(scanned, 'IT') };
  const area = AREA_SERVED.exec(wording);
  const count = area && COUNTS[(area[1] ?? area[2])!];
  return count ? windowEstimate(workingDayAfter(scanned, 'IT'), workingDayAfter(scanned, 'IT', { count })) : { expected_delivery: null };
}

// The day the depot agreed with the recipient, as it notes it beside the scan: "Concordato 10/11". The note has no year.
const AGREED = /^Concordat[oa] (\d{1,2})\/(\d{1,2})$/i;
/** The days ahead of its scan an agreed day may lie: a stale note's day would fall in the next year. */
const MAX_AGREED_DAYS = 60;

/** The agreed day in a scan's note, `YYYY-MM-DD`: the first such day from the scan's own on. */
export function glsItalyAgreedDay(note: string, scanned: string): string | null {
  const [, date, month] = AGREED.exec(note) ?? [];
  if (!date) return null;
  for (const year of [0, 1].map((later) => Number(scanned.slice(0, 4)) + later)) {
    const day = calendarDay(year, Number(month), Number(date));
    if (day && day >= scanned) return Date.parse(day) - Date.parse(scanned) <= MAX_AGREED_DAYS * 86_400_000 ? day : null;
  }
  return null;
}

/** A scan's sentence with the depot's note after it. */
export const withGLSItalyNote = (sentence: string, note: string): string => note ? `${sentence} (${note})` : sentence;

/** A scan's sentence without the depot's note. */
export const withoutGLSItalyNote = (sentence: string): string => sentence.replace(/ \(.*\)$/, '');

/** The stage the map gives a sentence, by `normalizeStatusWording` form. */
function mappedStage(normalized: string): Stage | undefined {
  const wording = withoutGLSItalyNote(normalized.replace(/^#(?=\p{L})/u, ''));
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

/**
 * The scans carry a sentence and no code, read whole, so a provider that names GLS Italy behind a scan, as Postal Ninja
 * does, stages its copy by this map.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code ? undefined : mappedStage(wording),
  gaps: [],
  wholeWording: true,
};
