import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';

/**
 * The languages Chronopost's tracking service words its scans in besides French, as it gives them for
 * the request's `language` (`en_GB`), that the adapter words scans in. The adapter asks in French,
 * which its map reads, and words each scan for the reader from Chronopost's own sentences in this
 * table, taken from its replies for public numbers. Its German and Spanish word several scans as
 * another, a postponement as a wrong address or the sender's preparation as a handover to DPD.
 */
export const CHRONOPOST_LANGUAGES = ['en'] as const;
export type ChronopostLanguage = (typeof CHRONOPOST_LANGUAGES)[number];

/** A scan's French sentence under Chronopost's event code, and Chronopost's own sentence for it in each language. */
export interface ChronopostSentence {
  readonly code: string;
  readonly fr: string;
  readonly en: string;
}

/**
 * Chronopost's sentences. A scan is worded only where its French is one of these under its code. Left
 * in French: the courier on the way to the pickup point (RB), which Chronopost's English words as the
 * parcel waiting there.
 */
export const CHRONOPOST_SENTENCES: readonly ChronopostSentence[] = [
  { code: 'A2', fr: "Colis retardé à l'agence de distribution", en: 'Shipment delayed at delivery agency' },
  { code: 'AB', fr: 'Colis mis à disposition au point de retrait', en: 'Available at retrieval point' },
  { code: 'CL', fr: 'Instruction de livraison reçue', en: 'Delivery instruction received' },
  { code: 'D', fr: 'Livraison effectuée', en: 'Delivered' },
  { code: 'DC', fr: "Colis en cours de préparation chez l'expéditeur", en: 'Shipment in preparation to be shipped' },
  { code: 'EC', fr: "Tri effectué dans l'agence de départ", en: 'Sorting done at departure depot' },
  { code: 'EI', fr: 'Colis entré dans le pays de destination', en: 'Arrival at inbound gateway' },
  { code: 'N', fr: 'Livraison reportée', en: 'Delivery postponed' },
  { code: 'O', fr: "Colis en cours d'acheminement", en: 'Outbound linehaul scan' },
  { code: 'P', fr: "Echec de livraison suite à l'absence du destinataire.", en: 'Delivery failed due to the absence of the recipient' },
  { code: 'SD', fr: 'Livraison reportée de 24h', en: 'Delivery postponed by 24hrs' },
  { code: 'SD', fr: "Tri effectué dans l'agence de distribution", en: 'Sorted at delivery location' },
  { code: 'SK', fr: "Colis en attente d'informations complémentaires de votre part", en: 'Awaiting for additional informations from you' },
  { code: 'SM', fr: 'Destinataire informé par SMS ou mail', en: 'Recipient informed by SMS or email' },
  { code: 'T', fr: "Entrée dans l'agence", en: 'Arrival in depot' },
  { code: 'TA', fr: 'Colis en cours de livraison', en: 'Shipment out for delivery' },
  { code: 'TA', fr: 'Colis en cours de livraison par le livreur', en: 'Shipment in delivery to the consignee' },
  { code: 'TP', fr: "Colis en cours d'acheminement", en: 'Parcel in transit' },
  { code: 'TS', fr: "Colis en cours d'acheminement", en: 'Shipment in transit' },
];

const key = (code: string | null | undefined, wording: string) => `${(code ?? '').trim().toUpperCase()} ${normalizeStatusWording(wording.replace(/[‘’]/g, "'"))}`;
const BY_FRENCH = new Map(CHRONOPOST_SENTENCES.map((sentence) => [key(sentence.code, sentence.fr), sentence]));
const FRENCH = new Map<string, string>();
for (const sentence of CHRONOPOST_SENTENCES) {
  for (const language of CHRONOPOST_LANGUAGES) FRENCH.set(key(sentence.code, sentence[language]), sentence.fr);
}

/**
 * What a wording can be the label of: itself, or its start before a comment in brackets ("Colis en cours
 * d'acheminement (Acheminé sur une liaison internationale)"). A label can end with brackets of its own.
 */
export function chronopostLabels(wording: string): string[] {
  const cuts = [wording.lastIndexOf(' ('), wording.indexOf(' (')].filter((at) => at > 0);
  return [...new Set([wording, ...cuts.map((at) => wording.slice(0, at))])];
}

/** Chronopost's sentence for a reader of `language` in place of the French one of a scan with `code`, or the French one when the table has none; a comment after it stays as written. */
export function chronopostSentence(code: string | null | undefined, french: string, language: ChronopostLanguage): string {
  for (const label of code ? chronopostLabels(french) : []) {
    const sentence = BY_FRENCH.get(key(code, label))?.[language];
    if (sentence) return sentence + french.slice(label.length);
  }
  return french;
}

/** The table's French sentence a sentence of the table words, in any of its languages, for a scan with `code`, without a comment after it; undefined for any other. */
export function chronopostFrench(code: string | null | undefined, wording: string): string | undefined {
  return code ? chronopostLabels(wording).map((label) => FRENCH.get(key(code, label))).find((french) => french !== undefined) : undefined;
}

/** A result with its scans worded for a reader of `language`, French without one; the latest status follows the scan it words. */
export function chronopostWorded(result: CarrierResult, language: ChronopostLanguage | undefined): CarrierResult {
  if (!language || !result.events) return result;
  const word = (event: CarrierEvent): CarrierEvent => {
    const description = event.description ? chronopostSentence(event.provider_code, event.description, language) : event.description;
    return description === event.description ? event : { ...event, description };
  };
  const events = result.events.map(word);
  const headline = result.events.findIndex((event, index) => event.description === result.last_status_text && events[index] !== event);
  return {
    ...result,
    events,
    ...(headline >= 0 ? { last_status_text: events[headline]!.description } : {}),
  };
}
