import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { comparableText } from './status.js';

/**
 * The language DPD France's trace page words its rows in besides French, at `/en/trace/{number}`;
 * its other paths show no rows. The adapter reads the French page, which its map reads, and words
 * each row for the reader from DPD France's own sentences in this table, taken from the English page
 * of public numbers, or from a provider's copy of it, row by row at the same date and clock.
 */
export const DPD_FRANCE_LANGUAGES = ['en'] as const;
export type DPDFranceLanguage = (typeof DPD_FRANCE_LANGUAGES)[number];

/** A row's French sentence and DPD France's own sentence for it in each language. */
export interface DPDFranceSentence {
  readonly fr: string;
  readonly en: string;
}

/** DPD France's sentences. A row is worded only where its French is one of these, compared as the map compares wording. */
export const DPD_FRANCE_SENTENCES: readonly DPDFranceSentence[] = [
  { fr: "Votre colis est en préparation chez l'expéditeur", en: 'Your parcel is being prepared by the sender' },
  { fr: 'Votre colis a été pris en charge dans notre réseau', en: 'Your parcel has been handed over to our network' },
  { fr: 'Votre colis a été pris en charge par notre livreur', en: 'We have collected your parcel' },
  {
    fr: 'Le destinataire est informé par SMS de la prise en charge de son colis dans notre réseau',
    en: 'The consignee is informed by SMS of the arrival of his parcel in our network',
  },
  {
    fr: 'Le destinataire est informé par e-mail de la prise en charge de son colis dans notre réseau',
    en: 'The consignee is informed by e-mail of the arrival of his parcel in our network',
  },
  { fr: 'Votre colis est en transit dans notre réseau', en: 'Your parcel is on its way through our network' },
  { fr: 'Votre colis est en cours de livraison', en: 'Your parcel is being delivered' },
  {
    fr: 'Le destinataire est informé par SMS de la livraison de son colis ce jour',
    en: 'The consignee is informed by SMS of the delivery of his parcel today',
  },
  {
    fr: 'Le destinataire est informé par e-mail de la livraison de son colis ce jour',
    en: 'The consignee is informed by e-mail of the delivery of his parcel today',
  },
  { fr: "Nous n'avons pas pu livrer votre colis", en: "We couldn't deliver your parcel" },
  {
    fr: 'Le destinataire était absent lors du passage de notre livreur, nous avons déposé votre colis en point Pickup',
    en: 'The consignee was absent when our driver attempted delivery, so we dropped off your parcel at a Pickup point',
  },
  {
    fr: 'Votre colis est disponible en relais Pickup, nous en avons informé le destinataire par SMS/e-mail',
    en: 'Your parcel is available in a Pickup parcelshop, and we have informed the consignee by SMS/e-mail',
  },
  {
    fr: 'Le destinataire est avisé par SMS de la disponibilté de son colis dans le relais Pickup',
    en: 'The consignee is notified by SMS of the availability of his parcel in the Pickup parcelshop',
  },
  {
    fr: 'Le destinataire est avisé par e-mail de la disponibilté de son colis dans le relais Pickup',
    en: 'The consignee is notified by e-mail of the availability of his parcel in the Pickup parcelshop',
  },
  {
    fr: 'Le destinataire est relancé par SMS quant à la disponibilité de son colis dans le relais Pickup',
    en: 'The consignee is reminded by SMS about the availability of his parcel in the Pickup parcelshop',
  },
  {
    fr: 'Le destinataire est relancé par e-mail quant à la disponibilité de son colis dans le relais Pickup',
    en: 'The consignee is reminded by e-mail about the availability of his parcel in the Pickup parcelshop',
  },
  {
    fr: 'Votre colis est livré . Colis retiré et signé par le destinataire',
    en: 'Your parcel has been delivered . Parcel collected and signed for by the consignee',
  },
];

/** A row's words as they are shown: a sentence the page writes twice in a row once, and without the word "Date" its template leaves in place of the planned day. */
export function dpdFranceWording(text: string): string {
  const half = (text.length - 1) / 2;
  const once = text[half] === ' ' && text.slice(0, half) === text.slice(half + 1) ? text.slice(0, half) : text;
  return once.replace(/( est programm[ée]e) date$/i, '$1');
}

// Built on first use: status.ts, which gives the comparison, reads this module too.
let tables: { readonly byFrench: Map<string, DPDFranceSentence>; readonly french: Map<string, string> } | undefined;
function lookup() {
  if (tables) return tables;
  const byFrench = new Map(DPD_FRANCE_SENTENCES.map((sentence) => [comparableText(sentence.fr), sentence]));
  const french = new Map<string, string>();
  for (const sentence of DPD_FRANCE_SENTENCES) {
    for (const language of DPD_FRANCE_LANGUAGES) french.set(comparableText(sentence[language]), sentence.fr);
  }
  tables = { byFrench, french };
  return tables;
}

/** DPD France's sentence for a reader of `language` in place of a row's French one, or the French one when the table has none. */
export function dpdFranceSentence(french: string, language: DPDFranceLanguage): string {
  return lookup().byFrench.get(comparableText(french))?.[language] ?? french;
}

/** The table's French sentence a sentence of the table words in any of its languages; undefined for any other. */
export function dpdFranceFrench(wording: string): string | undefined {
  return lookup().french.get(comparableText(dpdFranceWording(wording)));
}

/** A result with its rows worded for a reader of `language`, French without one; the latest status follows the row it words. */
export function dpdFranceWorded(result: CarrierResult, language: DPDFranceLanguage | undefined): CarrierResult {
  if (!language || !result.events) return result;
  const word = (event: CarrierEvent): CarrierEvent => {
    const description = event.description ? dpdFranceSentence(event.description, language) : event.description;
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
