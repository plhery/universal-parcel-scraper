import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';

/**
 * The languages La Poste's unified feed words its scans in besides French, as it gives them for the
 * request's `lang`; it refuses the others. The adapter asks in French, which its map reads, and words
 * each scan for the reader from La Poste's own sentences in this table, taken from the feed's replies
 * for public numbers in each language.
 */
export const LA_POSTE_LANGUAGES = ['en', 'de'] as const;
export type LaPosteLanguage = (typeof LA_POSTE_LANGUAGES)[number];

/** A scan's French sentence under La Poste's event code, and La Poste's own sentence for it in each language. */
export interface LaPosteSentence {
  /** The event code after the progress-bar group, as in `ACHNAT/ET1`. */
  readonly code: string;
  readonly fr: string;
  readonly en?: string;
  readonly de?: string;
}

/**
 * La Poste's sentences. A scan is worded only where its French is one of these under its code. Left in
 * French: the Colissimo pickup notice, whose English and German give 14 days in a shop where the French
 * gives 8, the German delivery of a parcel and into its letterbox, which La Poste's German words as
 * a delivery under way, and a parcel that travels on inside its destination country, which La Poste's German
 * words as still on its way there, and so does its English under `ET3`.
 */
export const LA_POSTE_SENTENCES: readonly LaPosteSentence[] = [
  {
    code: 'AG1',
    fr: "Votre colis est disponible dans votre point de retrait pendant un délai de 15 jours calendaires. Ne tardez pas à aller le chercher ! Il vous sera remis sur présentation d'une pièce d'identité originale.",
    en: "Your parcel is available at your pick-up point for a period of 15 calendar days. Don't put off picking it up! It will be given to you upon presentation of an original identity document.",
    de: 'Ihr Paket liegt 15 Kalendertage lang in Ihrer Abholstelle bereit. Holen Sie es bald ab! Gegen Vorlage eines Original-Ausweises wird es Ihnen ausgehändigt.',
  },
  { code: 'DI1', fr: 'La réception de votre envoi a bien été confirmée.', en: 'Receipt of your item has been confirmed.', de: 'Der Empfang Ihrer Sendung wurde bestätigt.' },
  { code: 'DI1', fr: 'Votre colis est livré dans votre boite aux lettres.', en: 'Your parcel has been delivered in your letter box.' },
  { code: 'DI1', fr: 'Votre colis est livré.', en: 'Your parcel has been delivered.' },
  {
    code: 'DI1',
    fr: "Votre envoi a été distribué au gardien ou à l'accueil.",
    en: 'Your item was delivered to the caretaker or to the reception desk.',
    de: 'Ihre Sendung wurde beim Pförtner oder am Empfang abgegeben.',
  },
  { code: 'DI1', fr: 'Votre envoi a été distribué dans la boîte à lettres.', en: 'Your item was delivered in the letterbox.', de: 'Ihre Sendung liegt in Ihrem Briefkasten.' },
  {
    code: 'DI1',
    fr: 'Votre envoi a été distribué en lot. Nous attendons la confirmation de sa réception.',
    en: 'Your item has been delivered as part of a grouping. We are waiting for confirmation of receipt.',
    de: 'Ihre Sendung wurde als Sammelzustellung zugestellt. Wir erwarten die Empfangsbestätigung.',
  },
  { code: 'DI1', fr: 'Votre envoi a été distribué.', en: 'Your item has been delivered.', de: 'Ihre Sendung wurde zugestellt.' },
  {
    code: 'DO2',
    fr: "Votre colis est en cours d'acheminement dans son pays de destination.",
    en: 'Your parcel is on its way in its destination country.',
  },
  {
    code: 'DR1',
    fr: 'La Poste est prête à prendre en charge votre envoi. Dès qu’il nous sera confié, vous pourrez suivre son trajet ici.',
    en: 'La Poste is ready to handle your item. As soon as it is given to us, you can follow its progress here.',
    de: 'La Poste erwartet die Übergabe Ihrer Sendung durch den Absender. Sobald die Sendung bei uns eingegangen ist, können Sie den Sendungsverlauf verfolgen.',
  },
  {
    code: 'DR1',
    fr: 'Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez votre expéditeur.',
    en: 'Your parcel will soon be handed over to us! It is being prepared by the sender.',
    de: 'Ihr Paket wird uns in Kürze übergeben! Ihr Absender ist dabei, es vorzubereiten.',
  },
  {
    code: 'EP1',
    fr: 'Votre Colissimo est en cours de traitement sur le site de tri local.',
    en: 'Your Colissimo is being processed at the local sorting site.',
    de: 'Ihr Colissimo wird in der lokalen Sortieranlage verarbeitet.',
  },
  {
    code: 'ET1',
    fr: "Votre colis est en cours d'acheminement vers la plate-forme logistique.",
    en: 'Your parcel is on its way to its first logistics platform.',
    de: 'Ihr Paket befindet sich auf dem Weg zu seiner ersten Logistikplattform.',
  },
  {
    code: 'ET1',
    fr: 'Votre colis est en transit sur nos plateformes logistiques.',
    en: 'Your parcel is transiting through our logistics platforms.',
    de: 'Ihr Paket durchläuft unsere Logistikplattformen.',
  },
  {
    code: 'ET1',
    fr: 'Votre envoi est en cours de transport vers son site de livraison.',
    en: 'Your item is in transit to its delivery hub.',
    de: 'Ihre Sendung befindet sich auf dem Weg zum Lieferort.',
  },
  {
    code: 'ET1',
    fr: 'Votre envoi est en transit sur nos plateformes logistiques.',
    en: 'Your item is transiting through our logistics platforms to be delivered to you as quickly as possible.',
    de: 'Ihre Sendung durchläuft unsere Logistikplattformen und wird Ihnen schnellstmöglich zugestellt.',
  },
  {
    code: 'ET2',
    fr: 'Votre colis est prêt à partir de son territoire d’expédition. Il va être remis au transporteur pour son acheminement.',
    en: 'Your parcel is ready to be forwarded from its shipping region. It will be given to the carrier for forwarding.',
    de: 'Ihr Paket ist bereit, vom Versandgebiet aus versendet zu werden. Es wird zum Versand an den Spediteur übergeben.',
  },
  {
    code: 'ET2',
    fr: 'Votre colis est prêt à quitter le territoire étranger. Il va être remis au transporteur pour son acheminement vers la France.',
    en: 'Your parcel is ready to be forwarded from its foreign territory. It will be given to the carrier for forwarding.',
    de: 'Ihr Paket ist bereit, vom fremden Territorium aus versendet zu werden. Es wird zum Versand an den Spediteur übergeben.',
  },
  {
    code: 'ET2',
    fr: 'Votre envoi est prêt à partir de son territoire d’expédition. Il va être remis au transporteur pour son acheminement.',
    en: 'Your item is ready to be forwarded from its shipping region. It will be given to the carrier for forwarding.',
    de: 'Ihre Sendung ist bereit, vom Versandgebiet aus versendet zu werden. Sie wird zum Versand an den Spediteur übergeben.',
  },
  {
    code: 'MD1',
    fr: 'Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.',
    en: 'Your parcel has arrived at its delivery hub. We are preparing its delivery.',
    de: 'Ihr Paket befindet sich an seinem Zustellungsort. Es wird von uns für die Zustellung vorbereitet.',
  },
  {
    code: 'MD1',
    fr: 'Votre envoi est sur son site de distribution. Nous le préparons pour le mettre en livraison.',
    en: 'Your item has arrived at its delivery hub. We are preparing its delivery.',
    de: 'Ihre Sendung befindet sich an ihrem Zustellungsort. Wir bereiten sie für die Zustellung vor.',
  },
  {
    code: 'PB1',
    fr: "Votre envoi n'a pas pu être distribué ce jour. Il sera remis en distribution au plus tôt. Nous vous prions d'accepter nos excuses.",
    en: 'Your item could not be delivered today. It will be delivered as soon as possible. We apologise for the inconvenience.',
    de: 'Ihre Sendung konnte heute nicht zugestellt werden. Die Zustellung wird baldmöglichst erneut versucht. Wir bitten Sie, die entstandenen Unannehmlichkeiten zu entschuldigen.',
  },
  {
    code: 'PC1',
    fr: "Votre colis a été déposé dans un point postal trop tardivement pour partir aujourd'hui. Il partira demain (hors dimanche et jours fériés).",
    en: 'Your parcel has been dropped off by the sender at a postal outlet. Unfortunately, it was too late for it to leave today. It will leave tomorrow (excluding Sundays and public holidays).',
    de: 'Ihr Paket wurde in einer Poststelle abgegeben, jedoch zu spät, um noch heute auf den Weg gebracht zu werden. Es wird morgen (außer Sonntag und Feiertagen) auf den Weg gebracht werden.',
  },
  {
    code: 'PC1',
    fr: 'Votre colis a été déposé dans un point postal.',
    en: 'Your parcel has been dropped off by the sender in a postal point.',
    de: 'Ihr Paket wurde vom Absender in einer Poststelle abgegeben.',
  },
  { code: 'PC1', fr: 'Votre envoi a été remis à La Poste.', en: 'Your item has been handed over to La Poste.', de: 'Ihre Sendung wurde La Poste übergeben.' },
  { code: 'PC1', fr: 'Votre envoi est pris en charge par La Poste.', en: 'Your item is being processed by La Poste.', de: 'Ihre Sendung wurde La Poste übergeben.' },
  {
    code: 'PC1',
    fr: 'Votre envoi est trié sur sa plateforme de départ.',
    en: 'Your shipment is being sorted on its departure platform.',
    de: 'Ihre Sendung wird auf ihrer Abgangsplattform sortiert.',
  },
  {
    code: 'PC2',
    fr: "Votre colis a été déposé par l'expéditeur chez notre partenaire postal dans son pays d'origine.",
    en: 'Your parcel has been dropped off by the sender with our postal partner in the country of origin.',
    de: 'Ihr Paket wurde vom Absender bei unserem Postpartner im Herkunftsland hinterlegt.',
  },
];

/** The event code of a provider code, `GROUP/CODE` or a code alone. */
const eventCode = (providerCode: string | null | undefined) => (providerCode ?? '').toLocaleUpperCase('en-US').split('/').at(-1) ?? '';
const key = (code: string, wording: string) => `${code} ${normalizeStatusWording(wording.replace(/[‘’]/g, "'"))}`;
const BY_FRENCH = new Map(LA_POSTE_SENTENCES.map((sentence) => [key(sentence.code, sentence.fr), sentence]));
const FRENCH = new Map<string, string>();
for (const sentence of LA_POSTE_SENTENCES) {
  for (const language of LA_POSTE_LANGUAGES) {
    const worded = sentence[language];
    // Two French sentences La Poste's German words alike read back as the first: their code gives both one stage.
    if (worded && !FRENCH.has(key(sentence.code, worded))) FRENCH.set(key(sentence.code, worded), sentence.fr);
  }
}

/** La Poste's sentence for a reader of `language` in place of the French one of a scan with `providerCode`, or the French one when the table has none. */
export function laPosteSentence(providerCode: string | null | undefined, french: string, language: LaPosteLanguage): string {
  return BY_FRENCH.get(key(eventCode(providerCode), french))?.[language] ?? french;
}

/** The table's French sentence a sentence of the table words, in any of its languages, for a scan with `providerCode`; undefined for any other. */
export function laPosteFrench(providerCode: string | null | undefined, wording: string): string | undefined {
  return FRENCH.get(key(eventCode(providerCode), wording));
}

/** A result with its scans worded for a reader of `language`, French without one; the latest status follows the scan it words. */
export function laPosteWorded(result: CarrierResult, language: LaPosteLanguage | undefined): CarrierResult {
  if (!language || !result.events) return result;
  const word = (event: CarrierEvent): CarrierEvent => {
    const description = event.description && event.provider_code ? laPosteSentence(event.provider_code, event.description, language) : event.description;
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
