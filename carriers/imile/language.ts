import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { handoverTemplate } from '../../core/status/deliveredTo.js';
import { respelled } from '../../core/status/spelling.js';
import { cainiaoSentence } from '../aliexpress/language.js';
import { driverContact, IMILE_AT_STATION, PLACE_RECEIVER } from './wording.js';

/**
 * The languages besides English iMile's tracker words its scans in when the request's `lang` header
 * names one: Spanish as iMile writes it for Mexico (`es_MX`), Italian (`it_IT`) and Portuguese as it
 * writes it for Brazil (`pt_BR`). It answers German, French and the other European languages with no
 * scans. The adapter asks in English, which its map reads, and words each scan for the reader with
 * iMile's own sentence from this table, taken from its replies in each language.
 */
export const IMILE_LANGUAGES = ['es', 'it', 'pt'] as const;
export type ImileLanguage = (typeof IMILE_LANGUAGES)[number];
type Worded = Readonly<{ en: string } & Partial<Record<ImileLanguage, string>>>;

/**
 * Each of iMile's sentences as the adapter shows it in English, and as iMile writes it in each language,
 * without the name in 【】 the adapter puts before it ("BOG: ") and without iMile's support line. `{place}`
 * is a centre's name, which every language keeps as written; `{station}` the scan's station, which the
 * translations of the receipt name and the English leaves to the scan's location; `{day}` a booked
 * delivery day; `{receiver}` who took a Brazilian parcel, from `IMILE_RECEIVERS`. `{type}` is who took
 * the parcel elsewhere, which the other languages leave out: the result names them in `signed_by`. A
 * type that names where the parcel was left, such as a mail box, keeps the English, which says it.
 * A language without the sentence keeps the English. Left out: Italian's driver assigned, which says a
 * delivery day was set; the Spanish and Italian clearance start, which read as a settlement and an
 * eviction; and the Spanish and Portuguese return after a failed delivery, which does not say the
 * parcel goes back. The Portuguese arrival keeps its second sentence, which iMile writes for every
 * centre, without the first, which names a distribution centre for some. iMile's doubled full stop
 * after the Spanish arrival is one, and its Italian order record opens with a capital.
 */
export const IMILE_SENTENCES: readonly Worded[] = [
  { en: 'Order submitted, pending to receive.', es: 'Orden creada, por recibir.', it: 'Ordine inviato, in attesa di ricezione.',
    pt: 'Pedido enviado, aguardando recebimento.' },
  { en: 'Order Submitted.', es: 'Orden Creada', pt: 'Pedido submetido' },
  { en: 'Your order has assigned pickup driver.', es: 'Tarea de recolección asignada al mensajero correspondiente.',
    it: 'Al tuo ordine è stato assegnato un autista per il ritiro.', pt: 'Seu pedido tem motorista de coleta designado.' },
  { en: 'Your order has been picked up.', es: 'Su paquete ha sido recogido.', it: 'Il tuo ordine è stato ritirato.', pt: 'Coletada' },
  { en: 'Shipment picked.', es: 'Paquete recolectado' },
  { en: 'The flight has taken off.', es: 'El avión ha despegado', it: 'Il volo è decollato.', pt: 'O voo decolou.' },
  { en: 'Flight Arrived - Waiting for customs clearance.', es: 'El avión ha llegado. -Esperando el despacho de Aduanas.',
    it: 'Volo arrivato - In attesa di sdoganamento.', pt: 'O voo chegou - Aguardando liberação alfandegária.' },
  { en: 'Clearance finished, shipment already uploaded to the truck, will be send to warehouse as soon.',
    es: 'El despacho de aduanas se ha completado, la carga se ha cargado al camión y se enviará al almacén lo antes posible.',
    it: 'Sdoganamento terminato, la spedizione già caricata sul camion, verrà inviata al magazzino il prima possibile.' },
  { en: 'Your order has been received.', es: 'Su paquete ha sido recibido en {station}.', it: 'Il tuo ordine è stato ricevuto presso {station}.',
    pt: 'Seu pedido foi recebido em {station}.' },
  { en: 'Received.', pt: 'Pedido Recebido' },
  { en: 'Arrived.', es: 'Llegado.' },
  { en: 'Your order has arrived at {place}', es: 'Su paquete ha llegado a {place}', it: 'Il tuo ordine è arrivato a {place}',
    pt: 'Seu pedido chegou ao armazém {place}.' },
  { en: 'Your order has been shipped from {place}.', es: 'Su paquete ha sido enviado desde {place}.', it: 'Il tuo ordine è stato spedito da {place}.',
    pt: 'Seu pedido foi enviado em {place}.' },
  { en: 'Parcel shipped to {place}.', es: 'Paquete en camino a {place}.' },
  { en: 'The driver has arrived at the warehouse.', pt: 'O motorista já chegou ao armazém.' },
  { en: 'Shipment is scheduled to [{day}].', es: 'Fecha de entrega programada en [{day}].', it: 'La spedizione è prevista per il giorno [{day}].',
    pt: 'O pedido chegará em [{day}].' },
  { en: 'Your order has assigned delivery driver.', es: 'Mensajero de entrega asignado.', pt: 'Seu pedido tem um motorista de entrega atribuído.' },
  { en: 'Dispatch task assigned to DA.', es: 'Tarea de entrega asignada al mensajero.' },
  { en: 'Our delivery associate is out for delivery.', es: 'Nuestro mensajero está entregando y nos pondremos en contacto con usted pronto.',
    it: 'Il nostro addetto alle consegne è fuori per la consegna e ti raggiungerà a breve.',
    pt: 'O motorista saiu para entrega e entrará em contato com você em breve.' },
  { en: 'Shipment out for delivery.', es: 'Paquete para entregar.', pt: 'Pacote em Rota de Entrega.' },
  { en: 'User not at home', es: 'El usuario no está en casa', it: 'Utente non a casa' },
  { en: 'Route not completed', es: 'Ruta no Completada', it: 'Giro non ultimato' },
  { en: 'Traffic, Strike, Bad weather', es: 'Tráfico, Huelga, Mal tiempo', it: 'Traffico, Sciopero, Maltempo' },
  { en: 'wrong address', es: 'Dirección Incorrecta.' },
  { en: 'Wrong Address(Insufficient address details)', pt: 'Endereço do cliente incorreto' },
  { en: 'Incorrect Postal Code', es: 'Código Postal Incorrecto', it: 'Codice postale errato' },
  { en: 'Incorrect House Number', es: 'Número o Portal Incorrecto', it: 'Numero civico errato' },
  { en: 'Delivery attempt finished,return to Local logistics company warehouse.', es: 'Su paquete ha sido devuelto al depósito de despacho',
    it: 'Tentativo di consegna terminato, restituire al magazzino della società logistica locale.',
    pt: 'Tentativa de entrega concluída, retorne ao armazém da empresa de logística local.' },
  // iMile's Spanish for that end says only that the parcel is back at the station, so it also words the adapter's own.
  { en: IMILE_AT_STATION, es: 'Su paquete ha sido devuelto al depósito de despacho' },
  { en: 'Your order has been delivered successfully.', es: 'Su paquete ha sido entregado con éxito.', it: 'Il tuo ordine è stato consegnato con successo.',
    pt: 'Seu pedido foi entregue com sucesso.' },
  { en: 'Your order has been delivered successfully, Receiver Type: {type}.', es: 'Su paquete ha sido entregado con éxito.',
    it: 'Il tuo ordine è stato consegnato con successo.', pt: 'Seu pedido foi entregue com sucesso.' },
  { en: 'Delivered.', es: 'Tu paquete ha sido entregado con éxito.' },
  { en: 'Your package was received by {receiver}.', pt: 'Seu pacote foi recebido por {receiver}.' },
  { en: 'Order delivery failed, returning to sender.', it: 'Consegna del pacco non riuscita; verrà reso al mittente.' },
  { en: 'Shipment received.', es: 'Paquete recibido.', it: 'Spedizione ricevuta.', pt: 'Remessa recebida.' },
  { en: 'Shipment return to {place}.', es: 'Paquete devuelto a {place}.', it: 'La spedizione è stata restituita a {place}.', pt: 'Remessa devolvida para {place}.' },
  { en: 'Shipment returned to origin.', es: 'Paquete devuelto al origen', it: "Spedizione restituita all'origine.", pt: 'Remessa devolvida à origem.' },
];

/** Who took a Brazilian parcel, as the English and the Portuguese reply name them. A delivery to anyone else keeps its English. */
export const IMILE_RECEIVERS: Readonly<Record<string, string>> = { Self: 'Proprietário', Concierge: 'Porteiro', Others: 'Outros', Family: 'Familiar' };

const LANGUAGES = ['en', ...IMILE_LANGUAGES] as const;
type Language = (typeof LANGUAGES)[number];
type Slot = 'place' | 'station' | 'day' | 'receiver' | 'type';
const SLOT = /\{(place|station|day|receiver|type)\}/g;
const SLOT_PATTERNS: Readonly<Record<Slot, string>> = {
  place: '.{1,120}?', station: '.{1,120}?', day: '[^\\]]{1,30}', receiver: '[^.,;]{1,40}', type: '[^.,;]{1,40}',
};

/** A sentence as a pattern whose named groups take its slots, in any case and spacing. */
function pattern(sentence: string): RegExp {
  const source = sentence.split(SLOT).map((part, index) => index % 2
    ? `(?<${part}>${SLOT_PATTERNS[part as Slot]})`
    : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')).join('');
  return new RegExp(`^${source}$`, 'iu');
}

const PATTERNS = IMILE_SENTENCES.map((sentence) => Object.fromEntries(LANGUAGES.filter((language) => sentence[language])
  .map((language) => [language, pattern(sentence[language]!)])) as Partial<Record<Language, RegExp>>);
const RECEIVER_KEYS = new Map(Object.keys(IMILE_RECEIVERS).map((receiver) => [receiver.toLocaleLowerCase('en-US'), receiver]));
const RECEIVER_ENGLISH = new Map(Object.entries(IMILE_RECEIVERS).map(([english, worded]) => [worded.toLocaleLowerCase('pt-BR'), english]));
// The name the adapter puts before a sentence, which iMile writes in 【】: "BOG: The flight has taken off.".
const HEADING = /^[^:]{1,120}: (?=\S)/;

// A place that closes with a full stop, before the full stop that closes the sentence, keeps one.
const fill = (sentence: string, slots: Partial<Record<Slot, string>>) => sentence.replace(SLOT, (_, slot: Slot) => slots[slot] ?? '').replace(/\.\.$/, '.');
// iMile heads its wrong-address reasons with "WA-" in English and "DI-" in Spanish; its Italian has no heading, and neither has the table.
const REASON_HEADING = /^(?:wa|di)-(?=\p{L})/iu;
const tidy = (text: string) => text.replace(/\s+/g, ' ').trim().replace(REASON_HEADING, '');

/** One sentence worded for `language` without its heading, or undefined when the table has none or a slot is missing. */
function sentenceIn(english: string, location: string, language: ImileLanguage): string | undefined {
  for (const [index, patterns] of PATTERNS.entries()) {
    const worded = IMILE_SENTENCES[index]![language];
    const match = worded ? patterns.en!.exec(english) : null;
    if (!match) continue;
    const slots: Partial<Record<Slot, string>> = { ...match.groups, station: location.trim() };
    if (worded!.includes('{station}') && !slots.station) return undefined;
    // The other languages leave the receiver's type out. One the shared reading of a handover knows stays in English, as its
    // template tells every reader who has the parcel.
    if (slots.type !== undefined && (PLACE_RECEIVER.test(slots.type.trim()) || handoverTemplate({ description: english, stage: 'delivered' }, undefined))) return undefined;
    if (slots.receiver !== undefined) {
      const receiver = RECEIVER_KEYS.get(slots.receiver.trim().toLocaleLowerCase('en-US'));
      if (!receiver) return undefined;
      slots.receiver = IMILE_RECEIVERS[receiver];
    }
    return fill(worded!, slots);
  }
  return undefined;
}

/**
 * A scan's English wording as iMile writes it for a reader of `language`, at the scan's location, with the
 * name before it kept and the driver's phone in brackets after it. A sentence the table does not hold stays
 * in English.
 */
export function imileSentence(english: string, location: string, language: ImileLanguage | 'en'): string {
  if (language === 'en') return english;
  const text = respelled(tidy(english));
  const contact = driverContact(text);
  if (contact) {
    const worded = imileSentence(contact.sentence, location, language);
    return worded === contact.sentence ? english : `${worded} (${contact.phone})`;
  }
  const whole = sentenceIn(text, location, language);
  if (whole !== undefined) return whole;
  const heading = HEADING.exec(text);
  const rest = heading ? sentenceIn(text.slice(heading[0].length), location, language) : undefined;
  return rest === undefined ? english : `${heading![0]}${rest}`;
}

/** One translated sentence back in English without its heading, or undefined. */
function englishOf(sentence: string): string | undefined {
  for (const [index, patterns] of PATTERNS.entries()) {
    for (const language of IMILE_LANGUAGES) {
      const match = patterns[language]?.exec(sentence);
      if (!match) continue;
      const slots: Partial<Record<Slot, string>> = { ...match.groups };
      if (slots.receiver !== undefined) {
        const receiver = RECEIVER_ENGLISH.get(slots.receiver.trim().toLocaleLowerCase('pt-BR'));
        if (!receiver) continue;
        slots.receiver = receiver;
      }
      return fill(IMILE_SENTENCES[index]!.en, slots);
    }
  }
  return undefined;
}

// The driver's phone the adapter puts after a sentence worded for a reader of another language.
const DRIVER_PHONE = / \(\+?\d[\d\s().\-/]{7,}\)$/;

/**
 * The English sentence a wording the adapter gave a reader of another language stands for, with the name
 * before it kept and without the driver's phone after it; undefined for an English wording and any other.
 */
export function imileEnglish(wording: string): string | undefined {
  const text = tidy(wording).replace(DRIVER_PHONE, '');
  const whole = englishOf(text);
  if (whole !== undefined) return whole;
  const heading = HEADING.exec(text);
  const rest = heading ? englishOf(text.slice(heading[0].length)) : undefined;
  return rest === undefined ? undefined : `${heading![0]}${rest}`;
}

/** iMile's own codes are numbers; the scans of Cainiao's leg in front of them carry Cainiao's action codes. */
const IMILE_CODE = /^\d{1,6}$/;
export const imileCode = (code: string | null | undefined) => !code || IMILE_CODE.test(code);
const imileScan = (event: CarrierEvent) => imileCode(event.provider_code);

/**
 * A result with its scans worded for a reader of `language`: iMile's with iMile's own sentences, and those of
 * Cainiao's leg with Cainiao's, as Cainiao words its standard steps for that reader.
 */
export function imileWorded(result: CarrierResult, language: ImileLanguage | 'en'): CarrierResult {
  if (language === 'en' || !result.events) return result;
  const events = result.events.map((event) => {
    if (!event.description) return event;
    const description = imileScan(event) ? imileSentence(event.description, event.location ?? '', language)
      : cainiaoSentence(event.provider_code, event.description, language);
    return description === event.description ? event : { ...event, description };
  });
  const newest = result.events[0];
  return {
    ...result,
    events,
    ...(newest && result.last_status_text === newest.description ? { last_status_text: events[0]!.description } : {}),
  };
}
