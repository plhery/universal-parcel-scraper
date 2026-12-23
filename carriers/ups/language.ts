import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';

/**
 * The languages UPS words its scans in besides English, as its Track API gives them for the request's
 * `locale` (`de_DE`, `fr_FR`). The adapter asks in English, which its map reads, and words each scan
 * for the reader from UPS's own sentences in this table, taken from its replies in each language.
 */
export const UPS_LANGUAGES = ['de', 'fr'] as const;
export type UpsLanguage = (typeof UPS_LANGUAGES)[number];

/**
 * UPS's sentence in each language for each English one, whatever the activity code. Left in English:
 * the export and import scans for a reader of German, as UPS's German leaves them; a government agency's
 * hold or release (VK), which shared rules read by its English; the service upgrade the French calls
 * an update; and the duties due, which the German reply gives in Spanish.
 */
export const UPS_SENTENCES: Readonly<Record<string, Partial<Record<UpsLanguage, string>>>> = {
  'Shipper created a label, UPS has not received the package yet.': {
    de: 'Versender hat einen Aufkleber erstellt, UPS hat das Paket noch nicht erhalten.',
    fr: 'L’expéditeur a créé une étiquette, UPS n’a pas encore reçu le colis.',
  },
  // The same label written after a scan: the first half of the sentence.
  'Shipper created a label.': { de: 'Versender hat einen Aufkleber erstellt.', fr: 'L’expéditeur a créé une étiquette.' },
  'UPS printed and applied the shipping label.': { fr: "UPS a imprimé et apposé l'étiquette d'expédition." },
  'A UPS Mobile shipment was created and is linked to this tracking number.': { fr: 'Un envoi UPS mobile a été créé et est associé à ce numéro de suivi.' },
  'Drop-Off': { de: 'Anlieferung', fr: 'Dépôt' },
  'Pickup Scan': { de: 'Abhol Scan', fr: "Lecture de l'enlèvement" },
  'RFID Confirmed Pickup': { de: 'RFID Abholung bestätigt' },
  'Arrived at Facility': { de: 'In Einrichtung eingetroffen', fr: 'Arrivée à l’installation' },
  'Departed from Facility': { de: 'Hat Einrichtung verlassen', fr: 'Départ de l’installation' },
  'Processing at UPS Facility': { de: 'Bearbeitung in UPS Einrichtung', fr: 'Traitement dans un centre UPS' },
  'Import Scan': { fr: "Lecture d'importation" },
  'Your package is on the way': { de: 'Ihr Paket ist unterwegs' },
  "Receiver's customs broker has been assigned. The shipment is now released to move in transit.": {
    de: 'Der Zollagent des Empfängers wurde zugewiesen. Die Sendung wurde jetzt für den Transit freigegeben.',
  },
  'Import charges are due and payable at delivery.': { de: 'Importgebühren sind bei Lieferung fällig und zahlbar.' },
  'Import C.O.D. (ICOD) charges have been paid or billed.': { de: 'ICOD-Gebühren (internationale Nachnahme) wurden bezahlt oder berechnet.' },
  'We’re sorry, your package has been delayed. We’re adjusting our delivery plans and will provide a new delivery date as soon as possible.': {
    de: 'Es tut uns leid, die Zustellung Ihres Pakets hat sich verzögert. Wir passen unsere Lieferpläne an und werden so bald wie möglich einen neuen Liefertermin angeben.',
    fr: 'Nous sommes désolés, votre colis a été retardé. Nous ajustons nos plans de livraison et nous vous fournirons une nouvelle date de livraison dès que possible.',
  },
  'UPS will be in your area and will deliver your package a day early.': { fr: 'UPS sera dans les environs et livrera votre colis un jour plus tôt.' },
  'Loaded on Delivery Vehicle': { de: 'Wurde in das Zustellfahrzeug geladen', fr: 'Chargement dans le véhicule de livraison effectué' },
  'Out For Delivery Today': { de: 'Wird heute zugestellt', fr: "En livraison aujourd'hui" },
  'Out For Delivery': { de: 'Wird zugestellt', fr: 'En cours de livraison' },
  'We tried to deliver to the business, but it was closed. A second attempt will be made the next business day.': {
    de: 'Das empfangende Geschäft war bei Zustellversuch geschlossen. Ein zweiter Versuch wird am nächsten Werktag durchgeführt.',
    fr: 'Nous avons essayé de livrer, mais l’entreprise était fermée. Une deuxième tentative sera faite le jour ouvrable suivant.',
  },
  "We were unable to deliver your package. It's on the way to a secure UPS Access Point™ location for pick up.": {
    de: 'Wir konnten ihr Paket nicht zustellen. Es ist auf dem Weg zu einem sicheren UPS Access Point™, wo Sie es abholen können.',
  },
  'Delivered to UPS Access Point™': { de: 'An UPS Access Point™ zugestellt' },
  'UPS Access Point™ possession': { de: 'Beim UPS Access Point™' },
  'The UPS Access Point™ location has prepared the package for return to UPS or pickup by UPS.': {
    fr: 'Le relais UPS Access Point™ a préparé le colis pour un retour/enlèvement UPS.',
  },
  DELIVERED: { de: 'ZUGESTELLT', fr: 'LIVRÉ' },
};

const WORDED = new Map(Object.entries(UPS_SENTENCES).map(([english, worded]) => [normalizeStatusWording(english), { english, worded }]));
const ENGLISH = new Map<string, string>();
for (const { english, worded } of WORDED.values()) {
  for (const sentence of Object.values(worded)) ENGLISH.set(normalizeStatusWording(sentence), english);
}

// A delivery's words close with where the parcel was left, as UPS gives it: "DELIVERED (Front Door)".
export const LEFT_AT = /^(.*\S)( \([^()]+\))$/s;

/** UPS's sentence for a reader of `language` in place of an English one, or the English one when the table has none. */
export function upsSentence(english: string, language: UpsLanguage | 'en'): string {
  if (language === 'en') return english;
  const [, sentence, note] = LEFT_AT.exec(english) ?? [];
  const worded = WORDED.get(normalizeStatusWording(english))?.worded[language];
  const beforeNote = sentence && WORDED.get(normalizeStatusWording(sentence))?.worded[language];
  return worded ?? (beforeNote ? beforeNote + note! : english);
}

/** The table's English sentence a sentence of the table words, in any of its languages; undefined for any other. */
export function upsEnglish(sentence: string): string | undefined {
  const [, worded, note] = LEFT_AT.exec(sentence) ?? [];
  const beforeNote = worded && ENGLISH.get(normalizeStatusWording(worded));
  return ENGLISH.get(normalizeStatusWording(sentence)) ?? (beforeNote ? beforeNote + note! : undefined);
}

/** A result with its scans and latest status worded for a reader of `language`. */
export function upsWorded(result: CarrierResult, language: UpsLanguage | 'en'): CarrierResult {
  if (language === 'en') return result;
  const word = (event: CarrierEvent): CarrierEvent => (event.description ? { ...event, description: upsSentence(event.description, language) } : event);
  return {
    ...result,
    ...(result.last_status_text ? { last_status_text: upsSentence(result.last_status_text, language) } : {}),
    ...(result.events ? { events: result.events.map(word) } : {}),
  };
}
