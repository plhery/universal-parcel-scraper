import { clean } from '../../core/transport/text.js';

// Four to six digits standing alone in scan text are a postcode far more often than anything else,
// except a date's year, as in "2026-10-24", "24/10/2026" or "March 10, 2026".
const POSTCODE_RUN = /(^|[^\p{L}\p{N}])(?<!\d{1,2}[-/.]\d{1,2}[-/.]|\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? \d{1,2},? ?)(?!\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?!\d))\d{4,6}(?![\p{L}\p{N}])/giu;
// The postcodes written otherwise in a delivery row's place: three and two digits (Greece, Czechia,
// Slovakia, Sweden), two and three or four and three with a dash (Poland, Portugal), letters and digits
// (Canada, the United Kingdom) and four digits and two letters (the Netherlands).
const POSTCODE_FORM = /(^|[^\p{L}\p{N}])(?:\d{3} \d{2}|\d{2}-\d{3}|\d{4}-\d{3}|[A-Z]\d[A-Z] ?\d[A-Z]\d|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}|\d{4} ?[A-Z]{2})(?![\p{L}\p{N}])/gu;
// A country's letters before a postcode, as in "CH-8001", "NL-1012 AB" or "SK-811 01", go with it.
const POSTCODE_COUNTRY = /(^|[^\p{L}\p{N}])[A-Z]{1,2}-(?=(?:\d{3} \d{2}|\d{2}-\d{3}|\d{4}-\d{3}|\d{4} ?[A-Z]{2}|\d{4,6})(?![\p{L}\p{N}]))/gu;
// Brazil's postcodes, five and three digits, and the United States' nine digits.
const LONG_POSTCODE = /(?<![\p{L}\p{N}])\d{5}-\d{3,4}(?![\p{L}\p{N}])/gu;
// Brackets a postcode leaves empty.
const EMPTY_BRACKETS = /\(\s*\)|（\s*）/g;
// A signatory's name follows these markers, the last of them Australia Post's: "Left with concierge/reception with signature from …".
const SIGNATORY = /(?:签收人|signed (?:for )?by|signatory|with signature from\b)[\s\S]*$/i;

// The interface replies in GBK, which has no room for some spaces: one between two words, or between a
// month and its day ("November?4"), arrives as `?`.
const LOST_SPACE = /(?<=[\p{L}\p{N}])\?(?=[\p{L}\p{N}])/gu;
// GBK has no ô, ç or î either, so a French row the tracker copies from the destination's post loses them to `?` too,
// as Colissimo's "Votre Colissimo va bient?t nous être confié !" and "Il sera mis en livraison au plus t?t.". In the
// words those rows use the letter comes back. So does the ç or ã of J&T Express Brazil's customs rows, copied on lines
// into Brazil: "Iniciado o processo de desembara?o aduaneiro", "A remessa foi desembara?ada pela aduana", "Revis?o de
// tributo concluída".
const LOST_LETTERS: readonly (readonly [RegExp, string])[] = [
  [/(?<=\b(?:bien)?t)\?(?=t\b)/gi, 'ô'], [/(?<=\b(?:entre|dé|de)p)\?(?=ts?\b)/gi, 'ô'],
  [/(?<=\bre)\?(?=u(?:e|s|es)?\b)/gi, 'ç'], [/(?<=\bbo)\?(?=tes?\b)/gi, 'î'],
  [/(?<=\bdesembara)\?(?=(?:o|ad[ao]s?)\b)/gi, 'ç'], [/(?<=\brevis)\?(?=o\b)/gi, 'ã'],
];
const restoreLetters = (value: string): string => LOST_LETTERS.reduce((text, [lost, letter]) => text.replace(lost, letter), value);

// A partner's row can come with its markup, escaped or not: DHL's "more information<a href=…> here.</a>".
const MARKUP = /<\/?[a-z][^<>]*>|&lt;\/?[a-z][\s\S]*?&gt;/gi;
const ENTITIES: Readonly<Record<string, string>> = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };
const ENTITY = /&(?:amp|quot|#39|apos|nbsp);/g;

const USPS = /\bUSPS\b/;
/** Whether a wording names USPS, as its scans at its facilities do. */
export const namesUsps = (wording: string | undefined): boolean => USPS.test(wording ?? '');

/** How a tenant's scan text is read. */
export interface HualeiTextOptions {
  /**
   * The tenant copies rows in a language whose letters GBK cannot hold, as Posti's Finnish ä and ö:
   * a question mark between two letters is then such a letter, kept as the track interface gives
   * it, not a space GBK lost.
   */
  readonly lostLetters?: true;
}

/** Text without markup, its lost letters and spaces back. */
function restored(value: string, options: HualeiTextOptions): string {
  const text = restoreLetters(value.replace(MARKUP, ' ').replace(ENTITY, (entity) => ENTITIES[entity]!));
  return options.lostLetters ? text : text.replace(LOST_SPACE, ' ');
}

/** Text on one line without the punctuation around it; nothing where no letter or digit is left. */
function trimmed(text: string, maxLength: number): string {
  const scan = clean(text, maxLength).replace(/^[\s,，:：;；/]+|[\s,，:：;；/]+$/g, '');
  return /[\p{L}\p{N}?]/u.test(scan) ? scan : '';
}

/**
 * Scan text as the status maps know it, without markup, a signatory or a postcode; nothing where no letter
 * or digit is left, as in a row worded ".", unless a question mark stands for letters GBK could not carry.
 */
export function hualeiScanText(value: string, maxLength = 500, options: HualeiTextOptions = {}): string {
  return trimmed(restored(value, options).replace(SIGNATORY, '').replace(POSTCODE_COUNTRY, '$1').replace(POSTCODE_FORM, '$1')
    .replace(POSTCODE_RUN, '$1').replace(EMPTY_BRACKETS, ''), maxLength);
}

/** Scan text as it is shown, with the signatory and the postcode it names. */
export const hualeiWholeText = (value: string, maxLength = 500, options: HualeiTextOptions = {}): string =>
  trimmed(restored(value, options), maxLength);

// What some trackers print in a row's place when it has none: the platform's "SYSTEM", alone or after a
// country's code as a relayed label row gives it ("US, SYSTEM, SYSTEM"), a form's "Delivery Location",
// "海关", Chinese for customs, on a customs row, and "Linehaul Agent", the role of whoever moves the
// parcel between airports, on the departure from a transit facility that SXW Express and Shengao write,
// and "KJ", 跨境 for cross-border, on Shengao's own rows.
const NO_PLACE = /^(?:(?:[A-Z]{2}, ?)?system(?:, ?system)*|delivery location|linehaul agent|海关|kj)$/i;

// The line-haul partner that SZST's and Xinshu's lines to Europe hand parcels to writes most of its rows twice: once as
// written, once after its kind of event, as "InTransit,  Parcel departure in Shenzhen Sorting Centre." or "Delivered The
// shipment has been successfully delivered". A kind in two words goes before a comma or a space; one in a word, before a
// space and a capital, so that a wording that starts with it ("Delivered, …") stays whole.
const EVENT_KIND = /^(?:(?:DataReceived|InfoReceived|InTransit|PickedUp|OutForDelivery|DeliveryTried|DeliveryReady|DeliveryFailed|AvailableForPickup)(?:\s*,\s*|\s+)|(?:Delivered|Exception|Returned)\s+(?=[A-Z]))(?=\S)/;

/** A row's wording without the line-haul partner's kind of event before it. */
export const withoutEventKind = (content: string): string => content.trim().replace(EVENT_KIND, '');

// The words Poste Italiane puts before the depot that delivers, in a row copied from it: "dalla sede operativa di ROMA (RM)".
const ITALIAN_DEPOT = /^dalla sede operativa di\s+/i;

// The offset of a row's wall clock, which a line writes after its place on some rows and not on their copies: "HK+08:00",
// "EXAMPLE CITY, CHINA-05:00", "31000000;+08:00" after China Post's code for an office.
const PLACE_OFFSET = /[\s;,]*[+-]\d{2}:\d{2}\s*$/;

/** A row's place as scan text, without the offset after it, or nothing where the tracker prints a word or a bare number for no place. */
export function hualeiPlace(value: string, options: HualeiTextOptions = {}): string {
  const place = hualeiScanText(value.replace(PLACE_OFFSET, ''), 200, options).replace(ITALIAN_DEPOT, '');
  return NO_PLACE.test(place) || !/[\p{L}?]/u.test(place) ? '' : place;
}

// A partner's empty field, joined to its wording as a word: "CANADA, The item is out for delivery,null".
const NULL_TAIL = /(?<=\S)\s*[,，]\s*null$/i;

/**
 * A row's place as it is shown, its postcode a part of its own beside its town: "Example Town, 00000, ZZ" for
 * "00000 Example Town, ZZ". Nothing where the tracker prints a word for no place.
 */
export function hualeiShownPlace(value: string, options: HualeiTextOptions = {}): string {
  const place = hualeiPlace(value, options);
  // A country's code alone, in small letters on some rows ("fr").
  if (/^[a-z]{2}$/.test(place)) return place.toUpperCase();
  const whole = trimmed(restored(value.replace(PLACE_OFFSET, ''), options).replace(SIGNATORY, ''), 200).replace(ITALIAN_DEPOT, '');
  if (place === whole || (!place && hualeiScanText(value, 200, options))) return place;
  return whole.split(/[,，]/).flatMap((part) => {
    const text = part.trim();
    const town = hualeiScanText(text.replace(LONG_POSTCODE, ''), 200, options).replace(/^[\s-]+|[\s-]+$/g, '');
    if (town === text) return [text];
    if (text.includes(town)) return [town, text.replace(town, '').replace(/^[\s(（]+|[\s)）]+$/g, '')];
    // A postcode between two names, as in "ZZ 00000 US", stands between them; one written into a word stays as it is.
    const [words, names] = [text.split(/\s+/), town.split(/\s+/)];
    const ahead = names.findIndex((name, index) => name !== words[index]);
    const after = words.length - names.length + ahead;
    if (ahead < 1 || words.slice(after).join(' ') !== names.slice(ahead).join(' ')) return [text];
    return [names.slice(0, ahead).join(' '), words.slice(ahead, after).join(' '), names.slice(ahead).join(' ')];
  }).filter(Boolean).join(', ');
}

/** Who a row's wording says signed for the parcel, or nothing. */
export function hualeiSignatory(content: string, options: HualeiTextOptions = {}): string {
  const named = /(?:签收人|signed (?:for )?by|signatory|with signature from\b)([\s\S]*)$/i.exec(hualeiWholeText(content, 500, options))?.[1] ?? '';
  return hualeiSigner(named.replace(/^[\s:：【[]+/, '').split(/[。，,；;】\]]|(?<=\p{L}{2})\.(?:\s|$)/u)[0]!);
}

// What a signature field holds that names nobody.
const NO_SIGNER = /^(?:ok|n\/?a|null|none|yes|signed|signature|system|(?:已)?签收)$/i;

/** A signature field's name, or nothing for a number, a mark or a word that names nobody, whatever marks stand around it (".OK"). */
export function hualeiSigner(value: unknown): string {
  const name = typeof value === 'string' ? clean(value, 120) : '';
  const word = name.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
  return word && !NO_SIGNER.test(word) ? name : '';
}

/**
 * A row's wording as scan text, without its place where the tracker writes that place again at the
 * head of the wording: "US, SYSTEM, SYSTEM, Shipping Label Created" at "US, SYSTEM, SYSTEM".
 */
export function hualeiWording(content: string, location: string, options: HualeiTextOptions = {}): string {
  return withoutPlaceAhead(hualeiScanText(content, 500, options), hualeiScanText(location, 200, options));
}

/** The same wording as it is shown, with the signatory and the postcode it names. */
export function hualeiShownWording(content: string, location: string, options: HualeiTextOptions = {}): string {
  return withoutPlaceAhead(hualeiWholeText(content, 500, options), hualeiWholeText(location, 200, options));
}

function withoutPlaceAhead(content: string, place: string): string {
  const wording = content.replace(NULL_TAIL, '');
  if (!place || wording.slice(0, place.length).toLowerCase() !== place.toLowerCase()) return wording;
  const rest = /^\s*[,，]\s*(\S[\s\S]*)$/.exec(wording.slice(place.length));
  return rest ? rest[1]! : wording;
}
