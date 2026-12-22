import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';

/**
 * The languages DPD Germany words its scans in besides English: the app's service in German, the
 * guest API in German and French. The adapter asks both in English, which its map reads, and words
 * each scan for the reader from DPD's own sentences in this table, taken from their replies in each
 * language. A French reader keeps the app's scans in English, since the app has no French.
 */
export const DPD_DE_LANGUAGES = ['de', 'fr'] as const;
export type DpdDeLanguage = (typeof DPD_DE_LANGUAGES)[number];

/** One English sentence and DPD's own in each language; `code` for the guest API's coded scans, none for the app's. */
export interface DpdDeSentence {
  readonly code?: string;
  readonly en: string;
  readonly de?: string;
  readonly fr?: string;
}

/**
 * DPD's sentences. The app's scans carry no code. The guest API's come with DPD's code, and its
 * sentence for one code can differ by language in what it adds, so a scan is worded only where DPD's
 * sentence says what the English says: the German out-for-delivery and sorted scans both say the
 * parcel is on its way, as the French do. Left in English: sentences whose translation names
 * instructions, a day, a reason or a readiness the English does not, or leaves out the return to
 * the depot, and the French delivery "at" a time the English gives as a latest time.
 */
export const DPD_DE_SENTENCES: readonly DpdDeSentence[] = [
  { en: 'Order information has been transmitted to DPD.', de: 'Auftragsdaten übermittelt' },
  { en: 'Parcel handed to DPD', de: 'Paket an DPD übergeben' },
  { en: 'Parcel handed to Pickup parcelshop by consignor.', de: 'Durch Versender an Pickup Paketshop übergeben' },
  { en: 'In transit.', de: 'Paket unterwegs.' },
  { en: 'At parcel delivery centre.', de: 'Im Paketzustellzentrum.' },
  { en: 'Transfer to DPD Pickup station by DPD driver.', de: 'Übergabe an DPD Pickup Station durch DPD Zusteller.' },
  { en: 'Redirected to the following Pickup parcelshop:', de: 'Umleitung auf folgenden Pickup Paketshop:' },
  { en: 'Out for delivery.', de: 'In Zustellung.' },
  { en: 'Unfortunately we have not been able to deliver your parcel.', de: 'Leider konnten wir Ihr Paket nicht zustellen.' },
  { en: 'Back at parcel delivery centre after an unsuccessful delivery attempt.', de: 'Ihr Paket konnte nicht wie geplant zugestellt werden und ist wieder im Paketzustellzentrum.' },
  { en: "We're sorry but your parcel couldn't be delivered as arranged.", de: 'Paket konnte nicht wie geplant zugestellt werden.' },
  { en: 'Delivered by driver to DPD Pickup parcelshop/ station.', de: 'Übergabe durch Zusteller an DPD Pickup Paketshop/ Station.' },
  { en: 'Picked up from DPD Pickup station by consignee.', de: 'Vom Empfänger von DPD Pickup Station abgeholt.' },
  { en: 'Picked up from Pickup parcelshop by consignee.', de: 'Vom Empfänger im Pickup Paketshop abgeholt' },
  { en: 'Parcel has been left in: mail box', de: 'Paket wurde hinterlegt in: Briefkasten' },
  { en: 'Delivered.', de: 'Erfolgreich zugestellt.' },
  // The guest API's label for the hand-over, as the app words it.
  { code: 'PARCEL_HANDED', en: 'Parcel handed to DPD', de: 'Paket an DPD übergeben' },
  { code: 'ENA', en: 'We are exchanging data internally', de: 'Wir haben Ihre Daten integriert', fr: 'Nous avons bien reçu et intégré vos données' },
  { code: 'ORI', en: 'Your parcel arrived at our depot', de: 'Ihr Paket ist in unserem Netzwerk angekommen', fr: 'Votre colis a été pris en charge par notre réseau' },
  { code: 'SPL', en: 'Your parcel is on its way', de: 'Ihr Paket wird für die Lieferung vorbereitet', fr: 'Votre colis est en route' },
  { code: 'HUS', en: 'Your parcel is ready to be transported to our next premises', de: 'Ihre Pakete wurden sortiert und konsolidiert, um zu unserem nächsten Hub transportiert zu werden', fr: 'Vos colis ont été triés et regroupés pour être transportés vers notre prochain centre' },
  { code: 'PKY', en: 'We have collected your parcel', de: 'Ihr Paket befindet sich bei uns und ist auf dem Weg zu unserem Paketzustellzentrum', fr: "Nous avons votre colis. Il est en cours d'acheminement vers notre agence" },
  { code: 'DLI', en: 'Your parcel arrived at our delivery depot', de: 'Ihr Paket ist in unserem Paketzustellzentrum angekommen', fr: 'Votre colis est arrivé dans notre agence de livraison' },
  { code: 'DLS', en: 'Your parcel has been sorted and is ready for delivery', de: 'Ihr Paket ist unterwegs', fr: 'Votre colis est en route' },
  { code: 'DLO', en: 'Your parcel is out for delivery', de: 'Ihr Paket ist unterwegs', fr: 'Votre colis est en route' },
  { code: 'MSDLO', en: 'We informed you via email that your parcel will be delivered between {from} and {to}', de: 'Wir informierten Sie per E-Mail dass Ihr Paket zugestellt wird zwischen {from} und {to}', fr: 'Nous vous avons informé par courriel que votre colis sera livré entre {from} et {to}' },
  { code: 'MSDLX', en: "We couldn't send a notification with your delivery details", de: 'Wir konnten Ihnen keine Benachrichtigung mit Informationen über die Verfügbarkeit Ihres Pakets zusenden', fr: "Nous n'avons pas pu vous envoyer un avis pour vous informer de la disponibilité de votre colis" },
  { code: 'MIA', en: 'Your delivery has been scheduled according to your instructions', de: 'Wir haben Ihre Lieferanweisungen erhalten und berücksichtigt' },
  { code: 'MII', en: 'We received your instructions to deliver to your neighbour', fr: 'Nous avons reçu vos instructions de livraison concernant la redirection chez votre voisin' },
  { code: 'DEX', en: "We couldn't deliver your parcel as you weren't there for delivery", de: "Wir konnten Ihr Paket nicht liefern. Wir haben Ihnen eine 'Schade, wir haben Sie verpasst'-Karte hinterlassen" },
  { code: 'DLR', en: "We couldn't deliver your parcel and had to return it to the depot", de: 'Wir konnten Ihre Pakete nicht liefern und mussten sie ins Paketzustellzentrum zurückschicken' },
  { code: 'DEY', en: 'Your parcel has been delivered successfully', de: 'Ihr Paket wurde erfolgreich geliefert', fr: 'Votre colis a été livré' },
  { code: 'DOPKY', en: 'Your parcel has been dropped off in the retrieval point', de: 'Ihre Abgabe wurde an unserem Pickup parcelshop angenommen', fr: 'Le colis que vous avez déposé est en cours de traitement dans notre réseau Pickup' },
  { code: 'DEHD', en: 'Your parcel has been delivered to the retrieval point, it will soon be available for collection', de: 'Ihr Paket wurde an einen Abholort geliefert', fr: "Votre colis a été livré en point de retrait, nous vous informerons lorsqu'il sera disponible" },
  { code: 'DEHDY', en: 'Your parcel has been delivered to the retrieval point', de: 'Ihr Paket ist am Abholort eingetroffen', fr: 'Votre colis est arrivé au point de retrait.' },
  { code: 'DODEI', en: 'Your parcel is available at the retrieval point', de: 'Ihr Paket ist am Abholort eingetroffen', fr: 'Votre colis est arrivé au point de retrait.' },
  { code: 'DOMSDLO', en: 'Your parcel is available at the retrieval point', de: 'Ihr Paket befindet sich am Abholort', fr: 'Votre colis est disponible dans votre point de retrait.' },
  { code: 'DODEY', en: 'You have collected your parcel', de: 'Sie haben Ihr Paket abgeholt', fr: 'Vous avez enlevé votre colis' },
  { code: 'DODEH', en: 'Your parcel has been collected by the driver from the retrieval point', de: 'Das Paket wurde unserem Zusteller von der Abgabestelle übergeben', fr: 'Le point de retrait a remis votre colis à notre chauffeur.' },
];

// The app's return leg: the scan's own sentence, then the return.
const RETURN = { en: ' (Return to sender)', de: ' (Retoure an Versender)' } as const;

// A sentence with the reason the adapter adds to a failed attempt.
const REASONED = /^(.+?\.)( \(.+\))$/s;

// The English clock ("1:20 PM") and the German and French one ("13:20").
const TWELVE_HOUR = '\\d{1,2}:\\d{2} [AP]M';
const DAY_CLOCK = '\\d{2}:\\d{2}';

function dayClock(clock: string): string {
  const [, hour, minute, half] = /^(\d{1,2}):(\d{2}) ([AP])M$/i.exec(clock)!;
  return `${String((Number(hour) % 12) + (half!.toUpperCase() === 'P' ? 12 : 0)).padStart(2, '0')}:${minute}`;
}

function twelveHour(clock: string): string {
  const [hour, minute] = clock.split(':').map(Number) as [number, number];
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pattern = (sentence: string, clock: string) => new RegExp(`^${escape(sentence).replace(/\\\{(?:from|to)\\\}/g, `(${clock})`)}$`, 'iu');
const fill = (sentence: string, from: string, to: string) => sentence.replace('{from}', from).replace('{to}', to);

type Language = 'en' | DpdDeLanguage;
const key = (code: string | null | undefined, wording: string) => `${code ?? ''} ${normalizeStatusWording(wording)}`;
const BY_ENGLISH = new Map(DPD_DE_SENTENCES.filter((sentence) => !sentence.en.includes('{')).map((sentence) => [key(sentence.code, sentence.en), sentence]));
const ENGLISH = new Map<string, string>();
for (const sentence of DPD_DE_SENTENCES) {
  for (const language of DPD_DE_LANGUAGES) {
    const worded = sentence[language];
    if (worded && !worded.includes('{')) ENGLISH.set(key(sentence.code, worded), sentence.en);
  }
}
const CLOCKED = DPD_DE_SENTENCES.filter((sentence) => sentence.en.includes('{'));

function wordedSentence(code: string | null, english: string, language: DpdDeLanguage): string | undefined {
  const worded = BY_ENGLISH.get(key(code, english))?.[language];
  if (worded) return worded;
  for (const sentence of CLOCKED) {
    const clocks = sentence.code === code && sentence[language] ? pattern(sentence.en, TWELVE_HOUR).exec(english.trim()) : null;
    if (clocks) return fill(sentence[language]!, dayClock(clocks[1]!), dayClock(clocks[2]!));
  }
  return undefined;
}

/** DPD's sentence for a reader of `language` in place of an English scan with `code`, or the English one when the table has none. */
export function dpdDeSentence(code: string | null | undefined, english: string, language: Language): string {
  if (language === 'en') return english;
  const worded = wordedSentence(code ?? null, english, language);
  if (worded) return worded;
  // The app's return leg; its French stays English, as the app's other scans.
  if (!code && language === 'de' && english.endsWith(RETURN.en)) {
    const leg = wordedSentence(null, english.slice(0, -RETURN.en.length), language);
    if (leg) return `${leg}${RETURN.de}`;
  }
  // The reason of a failed attempt stays as DPD writes it.
  const [, sentence = '', reason = ''] = (!code && REASONED.exec(english)) || [];
  const attempt = sentence && wordedSentence(null, sentence, language);
  return attempt ? `${attempt}${reason}` : english;
}

/** The table's English sentence a sentence of the table words, in any of its languages, for a scan with `code`; undefined for any other. */
export function dpdDeEnglish(code: string | null | undefined, wording: string): string | undefined {
  const english = ENGLISH.get(key(code, wording));
  if (english) return english;
  for (const sentence of CLOCKED) {
    if (sentence.code !== (code ?? undefined)) continue;
    for (const language of DPD_DE_LANGUAGES) {
      const clocks = sentence[language] ? pattern(sentence[language], DAY_CLOCK).exec(wording.trim()) : null;
      if (clocks) return fill(sentence.en, twelveHour(clocks[1]!), twelveHour(clocks[2]!));
    }
  }
  if (!code && normalizeStatusWording(wording).endsWith(normalizeStatusWording(RETURN.de))) {
    const leg = ENGLISH.get(key(null, wording.trim().slice(0, -RETURN.de.length)));
    if (leg) return `${leg}${RETURN.en}`;
  }
  const [, sentence = '', reason = ''] = (!code && REASONED.exec(wording.trim())) || [];
  const attempt = sentence && ENGLISH.get(key(null, sentence));
  return attempt ? `${attempt}${reason}` : undefined;
}

/**
 * A result with its scans worded for a reader of `language`; the latest status follows its latest scan. A scan the map
 * leaves to its wording keeps the stage its English gives, since DPD's German or French can say less: "Your parcel is on
 * its way" is "Ihr Paket wird für die Lieferung vorbereitet". The latest scan stays the parcel's current stage.
 */
export function dpdDeWorded(result: CarrierResult, language: Language): CarrierResult {
  if (language === 'en' || !result.events) return result;
  const latest = result.events[0];
  const word = (event: CarrierEvent): CarrierEvent => {
    const description = event.description ? dpdDeSentence(event.provider_code, event.description, language) : event.description;
    if (!event.description || description === event.description) return event;
    const read = event.stage || (event === latest && result.current_stage) ? null : classifyWording(event.description);
    return { ...event, description, ...(read && read.source !== 'none' ? { stage: read.stage, stage_source: read.source } : {}) };
  };
  const events = result.events.map(word);
  return {
    ...result,
    events,
    ...(latest && result.last_status_text === latest.description && events[0]!.description ? { last_status_text: events[0]!.description } : {}),
  };
}
