import type { CarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';

/**
 * The languages J&T Express Germany's tracker words its scans in besides English, when the request
 * names one in `langType`. The adapter asks in English, which its map reads, and words each scan for
 * the reader from the tracker's own sentences in this table, taken from its replies in each language.
 */
export const J_AND_T_DE_LANGUAGES = ['de', 'fr', 'es', 'it', 'zh'] as const;
export type JAndTDeLanguage = (typeof J_AND_T_DE_LANGUAGES)[number];

const DELIVERED = 'Your package has been successfully delivered.';

// The delivery types the site offers, as the German reply names them. The French, Spanish, Italian
// and Chinese replies drop the type and say the recipient took the parcel, so a delivery with a type
// keeps its English for their readers. Garage has not been seen in German: it and any other type stand
// in the German sentence as the English reply gives them.
const GERMAN_DELIVERY_TYPES: Readonly<Record<string, string>> = {
  'Left with neighbor': 'Nachbar',
  'Front Door Porch': 'Haustür',
  'Front Desk Reception': 'Rezeption',
  'Garden Yard': 'Garten',
  Mailbox: 'Briefkasten',
};

/** The tracker's sentence in each language for each English one the adapter gives, as the adapter cleans it. */
export const J_AND_T_DE_SENTENCES: Readonly<Record<string, Partial<Record<JAndTDeLanguage, string>>>> = {
  'The shipment has been successfully picked up and is being prepared for transportation': {
    de: 'Die Sendung wurde erfolgreich abgeholt und wird derzeit für den Transport vorbereitet',
    fr: 'Le colis a été enlevé, en préparation pour le transport',
    es: 'El paquete ha sido recogido, en preparación para el transporte',
    it: 'Il pacco è stato ritirato, in preparazione per il trasporto',
    zh: '货物已揽收成功，运输准备中',
  },
  'The shipment arrives at the distribution center and is prepared for transport to the next destination.': {
    de: 'Die Sendung ist im Umschlagzentrum eingetroffen und wird für den Weitertransport zur nächsten Station vorbereitet.',
    fr: 'Le colis est arrivé au centre de transit et est en préparation pour la prochaine étape',
    es: 'El paquete ha llegado al centro de tránsito y se prepara para la siguiente etapa',
    it: 'Il pacco è arrivato al centro di smistamento ed è in preparazione per la tappa successiva',
    zh: '货物到达转运中心，做发往下一站的运输准备',
  },
  'The shipment is dispatched from the transit center to the next destination': {
    de: 'Die Sendung wird vom Umschlagzentrum an den nächsten Bestimmungsort versandt',
    fr: 'Le colis a quitté le centre de transit pour la prochaine étape',
    es: 'El paquete ha salido del centro de tránsito hacia la siguiente parada',
    it: 'Il pacco è partito dal centro di smistamento verso la tappa successiva',
    zh: '货物从转运中心发往下一站',
  },
  'Your package has been loaded and is on its way to you': {
    de: 'Die Sendung ist verladen und wird Ihnen in Kürze zugestellt',
    fr: 'Le colis est chargé, la livraison va commencer',
    es: 'El paquete está cargado, procederemos a la entrega',
    it: 'Il pacco è stato caricato, la consegna sta per iniziare',
    zh: '货物已完成装载，即将为您派送',
  },
  'Delivery failed because the address could not be found': {
    de: 'Die Zustellung der Sendung ist fehlgeschlagen, da die Adresse nicht gefunden werden konnte',
    fr: 'Échec de livraison : adresse introuvable',
    es: 'Entrega fallida: dirección no encontrada',
    it: 'Consegna non riuscita: indirizzo non trovato',
    zh: '货物派送失败，因地址找不到',
  },
  'Delivery failed, customer refused to accept': {
    de: 'Zustellung fehlgeschlagen, Annahme vom Kunden verweigert',
    fr: 'Échec de livraison : refusé par le destinataire',
    es: 'Entrega fallida: rechazado por el destinatario',
    it: 'Consegna non riuscita: rifiutato dal destinatario',
    zh: '货物派送失败，客户拒收',
  },
  'Returns have begun': {
    de: 'Die Rücksendung der Lieferung hat begonnen',
    fr: 'Le retour du colis a commencé',
    es: 'La devolución del paquete ha comenzado',
    it: 'Il reso del pacco è iniziato',
    zh: '货物开始退回',
  },
  'The shipment has been returned': {
    de: 'Die Rücksendung der Lieferung ist abgeschlossen',
    fr: 'Le retour du colis est terminé',
    es: 'La devolución del paquete se ha completado',
    it: 'Il reso del pacco è stato completato',
    zh: '货物已完成退回',
  },
  'Your parcel has been delivered to the pickup point. Please check your email for details': {
    de: 'Ihre Sendung wurde an der Abholstation hinterlegt. Bitte prüfen Sie Ihre E-Mails für Details',
    fr: "Le colis a été déposé au point de retrait indiqué ; consultez l'e-mail de notification de retrait",
    es: 'El paquete se ha depositado en el punto de recogida indicado; consulte el correo de aviso de recogida',
    it: "Il pacco è stato depositato nel punto di ritiro indicato; vedi l'e-mail di avviso di ritiro",
    zh: '货物已送至指定自提位置，详情请查看自提通知邮件',
  },
  'The package has been picked up by the recipient at the pickup station.': {
    de: 'Die Sendung wurde vom Empfänger an der Abholstelle abgeholt',
    fr: 'Le colis a été retiré au point relais par le destinataire',
    es: 'El paquete ha sido recogido en el punto por el destinatario',
    it: 'Il pacco è stato ritirato presso il punto dal destinatario',
    zh: '货物已由收件人从驿站取出',
  },
  // The Spanish reply puts the region before it and the person who took the parcel and the customer
  // service line after it; its first words are kept.
  [DELIVERED]: {
    de: 'Ihr Paket wurde erfolgreich zugestellt.',
    fr: 'Le colis a été livré au destinataire',
    es: '¡Envío entregado!',
    it: 'Il pacco è stato consegnato al destinatario',
    zh: '货物已成功交付收件人',
  },
  ...Object.fromEntries(Object.entries(GERMAN_DELIVERY_TYPES).map(([type, german]) => [
    `${DELIVERED} The delivery type is ${type}.`,
    { de: `Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist ${german}.` },
  ])),
};

const WORDED = new Map(Object.entries(J_AND_T_DE_SENTENCES).map(([english, worded]) => [normalizeStatusWording(english), { english, worded }]));
const ENGLISH = new Map<string, string>();
for (const { english, worded } of WORDED.values()) {
  for (const sentence of Object.values(worded)) ENGLISH.set(normalizeStatusWording(sentence), english);
}

// The delivered sentence with a delivery type the table does not hold, in English and in German.
const TYPED = /^Your package has been successfully delivered\. The delivery type is ([^.]+)\.$/iu;
const TYPED_DE = /^Ihr Paket wurde erfolgreich zugestellt\. Die Zustellart ist ([^.]+)\.?$/iu;

/** The tracker's sentence for a reader of `language` in place of an English one, or the English one when the table has none. */
export function jAndTDeSentence(english: string, language: JAndTDeLanguage | 'en'): string {
  const worded = language === 'en' ? undefined : WORDED.get(normalizeStatusWording(english))?.worded[language];
  const type = !worded && language === 'de' ? TYPED.exec(english)?.[1] : undefined;
  return worded ?? (type ? `Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist ${type}.` : english);
}

/** The table's English sentence a sentence of the table words, in any of its languages; undefined for any other. */
export function jAndTDeEnglish(sentence: string): string | undefined {
  const key = normalizeStatusWording(sentence);
  const type = TYPED_DE.exec(sentence.trim())?.[1];
  return ENGLISH.get(key) ?? WORDED.get(key)?.english ?? (type ? `${DELIVERED} The delivery type is ${type}.` : undefined);
}

/** A result with its scans worded for a reader of `language`. */
export function jAndTDeWorded(result: CarrierResult, language: JAndTDeLanguage | 'en'): CarrierResult {
  if (language === 'en') return result;
  const note = result.delivery_note;
  return {
    ...result,
    ...(result.last_status_text ? { last_status_text: jAndTDeSentence(result.last_status_text, language) } : {}),
    ...(note && language === 'de' ? { delivery_note: GERMAN_DELIVERY_TYPES[note] ?? note } : {}),
    ...(result.events ? { events: result.events.map((event) => (event.description ? { ...event, description: jAndTDeSentence(event.description, language) } : event)) } : {}),
  };
}
