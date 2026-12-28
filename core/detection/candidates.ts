/**
 * Candidate numbers inside free text.
 *
 * What it is: the two scans over a whole shipping message, or a URL with no
 * matching link rule, for the shapes in candidatePatterns.ts.
 * What it is not: no carrier decision of its own (it defers to the detection
 * engine) and no provider I/O.
 */
import type { CarrierId } from '../../generated/catalog.js';
import { calendarDay } from '../time/day.js';
import { brandCarrierIds, carrierIdFromName, isKnownCarrierName } from '../catalog/hints.js';
import { isAmazonTrackingNumber } from './amazon.js';
import { POSTAL_NUMBER_BEFORE_WORD, TRACKING_CANDIDATE_PATTERNS } from './candidatePatterns.js';
import { claimsByCheckDigit, detectCarrierMatch, namedOnlyCarriers } from './detect.js';
import { isValidDhlIdentcode } from './identcode.js';
import type { CarrierDetection, TrackingInputMatch } from './types.js';
import { isHostName, validTrackingNumberInText } from './valid.js';

/**
 * The most distinct candidates one reading of a text asks the detection
 * engine about. A shipping email or an order page offers a few hundred, and
 * the 16 KB a caller accepts, written as dense prose, about seven hundred; a
 * paste of thousands of distinct numbers would otherwise hold the thread for
 * a second. The first ones met are asked, in the order the scans meet them.
 */
export const MOST_TEXT_CANDIDATES = 1500;

/**
 * The candidates one reading has asked about. Detection reads a candidate in
 * capitals, so a spelling in other letter cases needs no second answer, and
 * one that no carrier claimed confidently is skipped by every later scan.
 */
export interface CandidateScan { readonly asked: Set<string> }

export function candidateScan(): CandidateScan {
  return { asked: new Set() };
}

/**
 * Whether a candidate mixes lower- and upper-case letters. A carrier prints a number's
 * letters in one case, and a link keeps the case it was given: such a run in a link is
 * a piece of a longer token, as a shop's click-tracking links hold, not a number.
 */
const mixesCase = (candidate: string) => /[a-z]/.test(candidate) && /[A-Z]/.test(candidate);

/**
 * The first candidate in the text that one carrier claims confidently, among
 * those `scan` has not asked about yet. A candidate holds a digit: some
 * carriers' shapes also fit a word, "additional" for one, and a word of a
 * message or a link is no number. A number typed alone is read whole, digits
 * or not. Read out of a link, a candidate mixing letter cases is skipped and
 * counted as asked, so a later reading of the same text skips it too. Set
 * aside, every candidate is counted as asked and none is read.
 */
export function recognizedNumberInScan(raw: string, scan: CandidateScan, options: { link?: boolean; setAside?: boolean } = {}): string | undefined {
  for (const pattern of TRACKING_CANDIDATE_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of raw.matchAll(pattern)) {
      const candidate = match[0].trim();
      if (!/\d/.test(candidate) && candidate !== raw.trim()) continue;
      const start = match.index + match[0].indexOf(candidate);
      // A tax number is skipped where its label stands, not asked about: the same number printed elsewhere is read there.
      if (followsTaxLabel(raw, start)) continue;
      if (headOfLongerIdentifier(raw, start + candidate.length, candidate)) continue;
      const key = candidate.toUpperCase();
      if (scan.asked.has(key)) continue;
      if (scan.asked.size >= MOST_TEXT_CANDIDATES) return undefined;
      scan.asked.add(key);
      if (options.setAside || (options.link && mixesCase(candidate))) continue;
      if (detectCarrierMatch(candidate).confidence === 'high') return candidate;
    }
  }
  return undefined;
}

// A tax or company number's label: "BTW: BE0123456789", "VAT No.", "USt-IdNr.:", "NIP", "DIČ", "IČ DPH", "CUI". Belgium's,
// Poland's and Slovakia's VAT numbers and some of Czechia's and Romania's are a country's code and ten digits, the shape
// of Amazon's tracking numbers, and a business prints its own in the signature of every email it sends.
const TAX_WORDS = String.raw`vat|btw|tva|ust|mwst|uid|nip|di[cč]|i[cč]\s*dph|cui|cif|nif|iva|moms|mva|alv|[aá]fa|pvm|pvn|ddv|oib|kmkr|tax|tin`;
const TAX_QUALIFIERS = String.raw`id|idnr|nr|no|n[°º]|number|nummer|num[eé]ro|n[uú]mero|reg|registration|intracom(?:munautaire)?|code`;
const TAX_LABEL = new RegExp(
  String.raw`(?<![\p{L}0-9])(?:${TAX_WORDS})(?:[\s.\-/]*(?:${TAX_QUALIFIERS})(?!\p{L}))*[\s.]*[:#]?\s*$`,
  'iu',
);

// A company register's label, which an email's legal footer prints beside the VAT line: "Handelsregister:", "Company
// number:", "KvK-nummer", "Org.nr". A Swedish company number written with its country's code is the shape of Amazon's
// numbers too. Generic words name the register only with a word for the number: "Company number", not "company".
const REGISTER_WORDS = [
  String.raw`handelsregister(?:nummer)?`, 'registernummer', 'hr[ab]', String.raw`companies\s+house`,
  String.raw`company(?:\s+reg(?:istration|istered|\.)?)?\s*(?:number|no|nr|n[°º])`, String.raw`registered(?:\s+company)?\s*(?:number|no|nr)`,
  'siren', 'siret', 'kvk', String.raw`kamer\s+van\s+koophandel`, 'organisationsnummer', 'organisasjonsnummer', String.raw`org\.?\s*(?:nr|no)`,
  'krs', 'regon', 'rea', String.raw`cvr`, 'y-tunnus',
].join('|');
// A register that names its court or city before the number: "RCS Paris B", "Registro Mercantil de Madrid".
const PLACED_REGISTER_WORDS = String.raw`rcs|registre\s+du\s+commerce(?:\s+et\s+des\s+soci[eé]t[eé]s)?|registergericht|registro\s+mercantil`;
const REGISTER_LABEL = new RegExp(
  String.raw`(?<![\p{L}0-9])(?:${REGISTER_WORDS}|(?:${PLACED_REGISTER_WORDS})(?:[\s,:]+\p{L}[\p{L}'’-]*){0,3})`
  + String.raw`(?:[\s.\-/]*(?:${TAX_QUALIFIERS})(?!\p{L}))*[\s.,]*[:#]?\s*$`,
  'iu',
);

/**
 * Whether the number starting at `index` of a text follows a tax number's or a company register's label on its line,
 * as a business's VAT and company numbers do in its signature: "BTW: BE0123456789", "Org.nr SE0123456789". Such a
 * number is no tracking number, whatever carrier its shape fits.
 */
export function followsTaxLabel(text: string, index: number): boolean {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  const before = text.slice(Math.max(lineStart, index - 48), index);
  return TAX_LABEL.test(before) || REGISTER_LABEL.test(before);
}

/**
 * Whether Amazon's shape, ending at `end` of a text, goes on with a hyphen and a digit: a firm's own number in an
 * email's footer, a country's code and ten digits, can: "DE0123456789-1". Amazon prints its numbers whole, so the
 * candidate is the head of a longer identifier.
 */
function headOfLongerIdentifier(text: string, end: number, candidate: string): boolean {
  return /^-\d/.test(text.slice(end, end + 2)) && isAmazonTrackingNumber(candidate);
}

/**
 * A postal number with the small word behind it as its country, for a text nothing else is read from:
 * "RR 123 456 785 de ist unterwegs".
 */
export function postalNumberBeforeWord(text: string): string | undefined {
  for (const match of text.matchAll(POSTAL_NUMBER_BEFORE_WORD)) {
    if (!followsTaxLabel(text, match.index) && detectCarrierMatch(match[0]).confidence === 'high') return match[0];
  }
  return undefined;
}

/** The first candidate in the text that one carrier claims confidently. */
export function recognizedNumberInText(raw: string): string | undefined {
  return recognizedNumberInScan(raw, candidateScan());
}

// The second word of a label. "No" and "ID" also start numbers, so they belong
// to the label only when they stand apart from what follows.
const LABEL_SUFFIX = String.raw`(?:numbers?(?:\s?\(s\))?(?!\p{L})|no\.|(?:no|id)(?![\p{L}0-9.]))`;
// A tracking label can also name its number a code: "Tracking code:", "Tracking-Code:". A parcel's
// code can be a locker's pickup code, so "code" names the number only after "tracking".
const TRACKING_CODE = String.raw`(?:\s*|-)codes?(?!\p{L})`;
// Other languages name the parcel or its tracking, with a word for its number
// before or after: "numéro de suivi", "Sendung Nr.", "número de envío", "numer
// przesyłki", "numéro d'expédition", or join the two: "Sendungsnummer", "zendingnummer".
// A courier's label names its waybill: "Waybill No.", "AWB", "número de guía". A
// customer service line is no label: "Service colis : 01 23 45 67 89".
const PARCEL_WORDS = String.raw`suivi|colis|envoi|exp[eé]dition|sendung|paket|pakket|zending|seguimiento|rastreo|env[ií]o|paquete|gu[ií]a`
  + String.raw`|tracciamento|spedizione|pacco|rastreio|rastreamento|encomenda|przesy[lł]k[ai]|paczk[ai]`;
const NUMBER_WORDS = String.raw`num[eé]ro|n[uú]mero|numer|nummer|nr\.?|n\.?\s?[°º]`;
// Words that name the parcel's number only beside a word for it: "Número de expedición", where "Fecha de
// expedición" dates it, "Consignment No.", "Shipping number", "Numer listu przewozowego", "Sendungs-Nr.", "Pakketnummer".
const NUMBER_LABEL = [
  String.raw`consignment\s+${LABEL_SUFFIX}`, String.raw`shipping\s+(?:numbers?(?:\s?\(s\))?(?!\p{L})|no\.)`,
  String.raw`(?:sendungs|paket(?:schein)?|(?:sendungs)?verfolgungs|zendings?|pakket|verzend)[\s-]?(?:nummer|nr\.?)(?!\p{L})`,
  String.raw`sendungsreferenz(?!\p{L})`,
  String.raw`(?:(?:${NUMBER_WORDS})\s*(?:della\s+|di\s+)?)?lettera\s+di\s+vettura(?!\p{L})(?:\s*(?:${NUMBER_WORDS}))?`,
  String.raw`(?:${NUMBER_WORDS})\s*(?:de\s+)?expedici[oó]n(?!\p{L})`,
  String.raw`(?:${NUMBER_WORDS}|c[oó]digo)\s*(?:de\s+)?seguimento(?!\p{L})`,
  String.raw`(?:${NUMBER_WORDS})\s*(?:listu\s+przewozowego|[śs]ledzenia)(?!\p{L})`,
  String.raw`номер\p{L}{0,2}\s+(?:для\s+)?(?:відстеження|відправлення|посилки)(?!\p{L})`,
].join('|');
// "Track & Trace", "Track-en-trace".
const TRACK_AND_TRACE = String.raw`track[\s-]*(?:&(?:amp;)?|\+|and|en|und)[\s-]*trace`;
// Labels a phone number, a shop's own number or a short code follows as well as a parcel's: the service line under
// "Sendungsverfolgung:", a goods note's "Номер накладной". `followsWideLabel` says which numbers they introduce.
// "Barcode" and "Localizador" are none of them: a product's, a ticket's and a booking's are digits alike.
const WIDE_LABEL = [
  String.raw`(?:tracking\s+(?:information|details|link)|sendungsverfolgung|ldv|[śs]ledzenie|${TRACK_AND_TRACE})(?=\s*[:：])`,
  String.raw`(?:sendungs-?(?:id|code)|identcode)(?!\p{L})`,
  String.raw`(?:${NUMBER_WORDS})\s*(?:di\s+tracciabilit[àa]|nadania)(?!\p{L})`,
  String.raw`номер\p{L}{0,2}\s+(?:накладно[йї]|ттн)(?!\p{L})`,
  // A shop's heading over the number alone, "Shipping", heads prices, days and addresses too: only a run as long as a
  // postal label's follows it.
  String.raw`shipping(?=[:：\s]{1,4}\d{20})`,
].join('|');
// A carrier's name can stand between a label and its number, before the word for the number
// or the separator: "N° de suivi DPD :", "Votre colis DPD n°", "Sendungsnummer DHL:". Up to
// three words of letters, read as few as the label needs; `keywordNumberInText` keeps only
// a name the catalog knows.
const NAME_WORD = String.raw`\p{L}[\p{L}'’&-]{0,19}`;
const CARRIER_NAME = String.raw`(?:\s+(?<carrier>${NAME_WORD}(?:\s+${NAME_WORD}){0,2}?)(?:\s*(?:${NUMBER_WORDS}))?)??`;
// A label can add in brackets what else its number is called, or whose it is: "Tracking Number (AWB):", "Tracking No [DPD]".
// Only a waybill's names and a carrier's the catalog knows are read past: "(order)" makes it another number's label.
const BRACKETED = String.raw`(?:\s*[(\[](?<bracketed>${NAME_WORD}(?:\s${NAME_WORD}){0,2})[)\]])?`;
const BRACKETED_LABEL = /^(?:awb|(?:air\s?)?way\s?bill|consignment|docket|tracking)(?:\s(?:no|number|id|code))?$/i;
// Russian: "трек-номер", "номер отправления", "почтовый идентификатор", "ШПИ".
const RUSSIAN_LABEL = String.raw`(?<!\p{L})(?:трек(?:инг)?[-\s]?(?:номер|код)[а-яё]{0,3}`
  + String.raw`|номер[а-яё]{0,2}\s+(?:для\s+)?(?:отслеживания|отправления|посылки|почтового\s+отправления)`
  + String.raw`|почтов(?:ый|ого|ым)\s+идентификатор[а-яё]{0,2}|шпи)(?!\p{L})`;
// Chinese has no space between words, so its label needs none before or after: the
// number must still start with a Latin letter or a digit. Never a bare "单号", which
// ends "订单号", an order number.
const CHINESE_LABEL = String.raw`(?:(?:运|運|快递|快遞|物流|包裹)(?:单|單)(?:号|號|编号|編號)|(?:运|運)(?:单|單)`
  + String.raw`|(?<!取)(?:快递|快遞|包裹)(?:号码|號碼|号|號)`
  + String.raw`|(?:追踪|追蹤|跟踪|跟蹤)(?:单号|單號|号码|號碼|编号|編號|号|號|码|碼))(?:\s*(?:是|为|為))?`;
// A label, and what can stand between it and its number.
const LABEL = String.raw`(?:(?<!\p{L})(?<wide>${WIDE_LABEL})|(?<!\p{L})(?:${NUMBER_LABEL})`
  + String.raw`|(?<!\p{L})${TRACK_AND_TRACE}(?:${TRACKING_CODE}|[\s-]*(?:${LABEL_SUFFIX}|(?:nummer|nr\.?)(?!\p{L})))`
  // "Tracking-Nr.", but no "tracking-id": a mailing tool's own id stands after it.
  + String.raw`|track(?:ing)?(?:\s*${LABEL_SUFFIX}|[\s-]*(?:nummer|nr\.?)(?!\p{L})|${TRACKING_CODE}`
  + String.raw`|\s+ref(?:erences?|\.)?(?!\p{L})(?:\s+${LABEL_SUFFIX})?|(?!\p{L}))`
  + String.raw`|(?:parcel|package|shipment|waybill|awb)(?:\s+(?:tracking(?!\p{L})|${LABEL_SUFFIX})|(?!\p{L}))`
  + String.raw`|(?<!service\s{1,3})(?:(?:${NUMBER_WORDS})\s*(?:(?:de|du|di|del|do|da)\s+|d')?)?(?:${PARCEL_WORDS})(?!\p{L})(?:\s*(?:${NUMBER_WORDS}))?`
  + String.raw`|${RUSSIAN_LABEL}|${CHINESE_LABEL}`
  // A joined word is read from its start: a later start in the same word reads no more, and would try every letter.
  + String.raw`|(?<!\p{L})\p{L}*(?:sendungs|paket|tracking|zending)nummer)`
  + CARRIER_NAME
  + BRACKETED
  // An email's template can print its separator twice: "Tracking Number: : 1234567899". Chinese and
  // Japanese text print a full-width colon.
  + String.raw`(?:\s+(?:is|est|es|ist|lautet|è|é|jest)(?:\s+(?:le|el|il|o))?(?![\p{L}0-9]))?\s*(?:[:：#-]\s*){0,2}`;
const LABELLED_NUMBER = new RegExp(
  LABEL
  // The token holds a digit, so a label followed by a plain word does not end the search. Groups
  // printed apart may follow it: "1Z 999 AA1 01 2345 6784".
  + String.raw`(?<number>(?=[A-Z0-9.-]{0,39}\d)(?:[A-Z0-9][A-Z0-9.-]{3,39}|[A-Z0-9][A-Z0-9.-]{1,2}(?=\s[A-Z0-9]*\d))`
  + String.raw`(?:\s[A-Z0-9]{2,6}(?![\p{L}0-9]))*)`,
  'giu',
);
// The groups a label's number can be printed in when letters stand apart from it, or its last groups are of one character
// or of many: "Z 123 4567 890", "6A 12345 67890 5", "1Z999 AA1 0123456784". `labelledGroups` says which make a number.
const LABELLED_GROUPS = new RegExp(LABEL + String.raw`(?<groups>[A-Z0-9]{1,14}(?: [A-Z0-9]{1,14}){1,8})(?![\p{L}0-9]|[.,:/-]\d)`, 'giu');
// A word that offers a second number: "tracking 1234567899 or 9987654321".
export const ALTERNATIVE_WORDS = 'or|oder|ou|o|of|lub';
const ALTERNATIVE_NUMBER = new RegExp(String.raw`^\s+(?:${ALTERNATIVE_WORDS})\s+[A-Z0-9.-]*\d`, 'i');
// A date, day or year first: "12.11.2026", "2026-11-12".
const DATE = /^(?:\d{1,2}([./-])\d{1,2}\1\d{2,4}|\d{4}([./-])\d{1,2}\2\d{1,2})$/;
// A year that a month and day follow, which Chinese and Japanese text prints with no space
// after it: "2026/11/12发货". A year marked 年 is a year whatever follows it: "2026年11月".
const YEAR_OF_DATE = /^\d{4}([./-])\d{1,2}\1\d{1,2}(?!\d)/;
const MARKED_YEAR = /^\d{4}\s*年/;
// A phone number in the French and Belgian layout: a 0, then two-digit groups printed apart.
const PHONE = /^0\d(?:[ .-]\d{2}){4}$/;

// Ten digits or more in one run that no letter, further group or decimal continues, longer than a pickup or booking code.
const LONG_DIGITS = /^\d{10,40}(?![\p{L}\d]|[.,/-]\d|[ \t]+\d)/u;
// A phone number written whole: at home, from abroad ("0049…"), or toll-free in North America and Russia.
const PHONE_DIGITS = /^(?:0\d{8,12}|00[1-9]\d{8,12}|1?8(?:00|33|44|55|66|77|88)\d{7}|8800\d{7})$/;

/**
 * Whether the text from a wide label's number on (WIDE_LABEL) starts with one a parcel can have: a long run of digits
 * in some carrier's shape that is no phone number, and after "Identcode" one with DHL's check digit.
 */
function followsWideLabel(label: string, after: string): boolean {
  const digits = LONG_DIGITS.exec(after)?.[0];
  if (!digits || PHONE_DIGITS.test(digits)) return false;
  return /^identcode$/i.test(label) ? isValidDhlIdentcode(digits) : detectCarrierMatch(digits, { inText: true }).confidence !== 'none';
}

/** Whether a labelled token is a date, written whole or ending a sentence. */
export function isDateToken(token: string): boolean {
  const value = token.replace(/[.,;:]+$/, '');
  if (!DATE.test(value)) return false;
  const [first, middle, last] = value.split(/[./-]/);
  const yearFirst = first!.length === 4;
  const year = Number(yearFirst ? first : last);
  const day = Number(yearFirst ? last : first);
  return calendarDay(year, Number(middle), day) !== null
    || (!yearFirst && calendarDay(year, day, Number(middle)) !== null);
}

/**
 * Whether a group is a calendar day printed with no separator: "20261112". A short number can spell one as well, so it
 * is a date only for what stands beside it: a date's label, or a longer number.
 */
export function isCompactDate(group: string): boolean {
  const [, year, month, day] = /^(20[23]\d)(\d{2})(\d{2})$/.exec(group) ?? [];
  return year !== undefined && calendarDay(Number(year), Number(month), Number(day)) !== null;
}

// A date's label and the day after it, printed with no separator: "Date d'envoi : 20261112", "Fecha de envío: 20261112",
// "Ship date 20261112". The words a parcel is named by, "envoi" or "colis", would introduce it as a number.
const LABELLED_DATE = new RegExp(
  String.raw`(?<!\p{L})(?:(?:date|data|fecha|datum)\s+(?:d['’]|(?:de|du|di|da|do|del|of)\s+(?:la\s+|l['’])?)?\p{L}{3,20}`
  + String.raw`|(?:ship(?:ping|ment)?|dispatch|delivery)\s+date)\s*[:：-]?\s*(?<day>\d{8})(?!\d)`,
  'giu',
);
/** A text without the days its labels say are dates (LABELLED_DATE). */
export const withoutLabelledDates = (text: string) =>
  text.replace(LABELLED_DATE, (written, day: string) => isCompactDate(day) ? ' ' : written);

/**
 * Whether a day printed with no separator is a date beside the number after it: some carrier's shape fits that number,
 * and none asks for the day as the first digits of one longer number, as APC Overnight's waybill does.
 */
export function isDayBeforeNumber(day: string, number: string): boolean {
  if (!isCompactDate(day) || detectCarrierMatch(number, { inText: true }).confidence === 'none') return false;
  const { candidates } = detectCarrierMatch(`${day.slice(0, 4)}9999${number}`);
  return detectCarrierMatch(day + number).candidates.every((carrier) => candidates.includes(carrier));
}

// A day printed with no separator, and the longer number after it: "Tracking 20261112 1234567899".
const DAY_BEFORE_NUMBER = /(?<![\p{L}\d./-])(?<day>\d{8})[ \t]+(?=(?<number>[A-Z]*\d[A-Z\d]{9,39})(?![\p{L}\d]|[./-]\d))/giu;
/** A text without the days that stand before a number (`isDayBeforeNumber`). */
const withoutDaysBeforeNumbers = (text: string) =>
  text.replace(DAY_BEFORE_NUMBER, (written, day: string, number: string) => isDayBeforeNumber(day, number) ? '' : written);

/**
 * Last resort: a number introduced by a "tracking number:" style label. A
 * label that offers two numbers names neither, and a date is no number, though
 * a later label may still introduce one. A number printed in groups is read
 * whole when a carrier claims it or when its groups are short and make eight
 * characters or more: "0034 0434 1234 5678". A text with no such label can
 * still use a carrier's name as one, for a number in that carrier's shape:
 * "DPD: 01234567890128", or a line that starts with the name and ends with the
 * number: "FedEx Fulfilled by Example Shop - Standard Shipping: 123456789012".
 */
export function keywordNumberInText(raw: string): string | undefined {
  return labelledTrackingNumber(raw)?.number;
}

/**
 * The number `keywordNumberInText` reads, and what detection makes of it. When the label names a carrier or a
 * brand, by the words before it ("DPD tracking number:"), between it and the number ("N° de suivi DPD :") or as
 * the label itself ("FedEx:"), the candidates narrow to the carriers the name stands for, and the one the number
 * fits, or the one its shape prefers, is named: a DPD number whose depot is German names DPD Germany. A number
 * whose shape is surely another carrier's keeps that carrier.
 */
export function keywordNumberMatchInText(raw: string): TrackingInputMatch | undefined {
  const labelled = labelledTrackingNumber(raw);
  return labelled && { trackingNumber: labelled.number, source: 'text', ...namedDetection(labelled.number, labelled.carriers) };
}

/** A number a label introduces, and the carriers the label names: none, a carrier, or a brand's networks. */
interface LabelledNumber { number: string; carriers: CarrierId[] }

function labelledTrackingNumber(text: string): LabelledNumber | undefined {
  const raw = withoutDaysBeforeNumbers(withoutLabelledDates(text));
  const labelled = labelledNumberInText(raw);
  if (labelled === null) return undefined;
  if (labelled && detectCarrierMatch(labelled.number).confidence === 'high') return labelled;
  return labelledGroups(raw, labelled?.number) ?? labelled ?? namedNumberInText(raw) ?? namedLineNumberInText(raw);
}

// Not a number of its own ("AB12345678 2 boxes") nor a count ("Parcel 1 2").
const FIRST_GROUP = /^(?:[A-Z]{1,4}|(?=[A-Za-z]*\d)(?!\d{1,3}$)[A-Za-z\d]{2,7})$/;
const COUNT_OR_POSTCODE = /^(?:\d{1,2}|\d{5})$/;

/**
 * The number a label introduces in groups of any length, read only when a carrier surely claims the groups together:
 * the most of them that one does. Letters alone are capitals, four at most, as "YT 2512 3456 7890 1234" and
 * "3S ABCD 123456789" print them, and ten digits or more after other digits are another number. None is read where fewer
 * groups can be the number: a carrier may claim the most of them, or the last stands before more words as a count or a
 * postcode does, "JJD 0003 9000 0012 3456 7890 2 boxes". Where such a last group makes the number one carrier's, only
 * its check digit says that it belongs to it: "6A 12345 67890 5 12 boxes". `cut` is the start of the number a first look read, which the
 * groups complete and no later label's replace.
 */
function labelledGroups(raw: string, cut = ''): LabelledNumber | undefined {
  const labels = new RegExp(LABELLED_GROUPS);
  for (let match = labels.exec(raw); match; match = labels.exec(raw)) {
    labels.lastIndex = match.index + 1;
    const { bracketed, carrier, groups, wide } = match.groups!;
    const name = carrier ?? (bracketed !== undefined && !BRACKETED_LABEL.test(bracketed) ? bracketed : undefined);
    const printed = groups!.split(' ');
    if (wide !== undefined || (name !== undefined && !isKnownCarrierName(name)) || !FIRST_GROUP.test(printed[0]!)) continue;
    const other = printed.findIndex((group, index) => !/\d|^[A-Z]{1,4}$/.test(group) || (group.length >= 10 && /\d/.test(printed[index - 1] ?? '')));
    for (let count = other < 0 ? printed.length : other; count > 1; count--) {
      const number = printed.slice(0, count).join('');
      if (number.length < 10 || !number.startsWith(cut)) continue;
      const last = printed[count - 1]!;
      const { carrier: claiming, confidence } = detectCarrierMatch(number);
      if (confidence === 'none' || (confidence === 'low' && COUNT_OR_POSTCODE.test(last))) continue;
      if (confidence === 'low' || !/\d/.test(last)) return undefined;
      const end = match.index + match[0].length - groups!.length + printed.slice(0, count).join(' ').length;
      if (last.length !== printed[count - 2]!.length && /^ [A-Z0-9]/i.test(raw.slice(end, end + 2))) {
        const fewer = detectCarrierMatch(number.slice(0, -last.length)).confidence;
        if (fewer === 'high' || (fewer === 'low' && COUNT_OR_POSTCODE.test(last) && claiming !== 'unknown' && !claimsByCheckDigit(claiming, number.toUpperCase()))) return undefined;
      }
      const lineStart = raw.lastIndexOf('\n', match.index - 1) + 1;
      const before = name !== undefined ? namedCarriers(name) : carriersNamedLast(raw.slice(lineStart, match.index));
      return { number, carriers: before.length ? before : carriersNamedAfter(raw.slice(end)) };
    }
  }
  return undefined;
}

/** The carriers a name stands for: its own carrier, and every network of a brand named bare ("DPD", "GLS"). */
function namedCarriers(name: string): CarrierId[] {
  const own = carrierIdFromName(name) as CarrierId | undefined;
  return [...new Set([...(own ? [own] : []), ...brandCarrierIds(name) as CarrierId[]])];
}

// Up to three words of letters that end a text, as they stand before a label: "Your DPD", "DHL Express".
const WORDS_BEFORE = /(?:^|[^\p{L}'’&-])(\p{L}[\p{L}'’&-]{0,19}(?:[ \t]+\p{L}[\p{L}'’&-]{0,19}){0,2})[ \t]*$/u;

/** The carriers the words that end a text name, the most words that name any first: "DHL Express" before "DHL". */
function carriersNamedLast(text: string): CarrierId[] {
  const words = WORDS_BEFORE.exec(text)?.[1]?.split(/[ \t]+/) ?? [];
  for (let count = words.length; count > 0; count--) {
    const carriers = namedCarriers(words.slice(-count).join(' '));
    if (carriers.length) return carriers;
  }
  return [];
}

/** The carriers the words that start a text name, the most words that name any first: "Royal Mail" before "Royal". */
function carriersNamedFirst(words: string[]): CarrierId[] {
  for (let count = words.length; count > 0; count--) {
    const carriers = namedCarriers(words.slice(0, count).join(' '));
    if (carriers.length) return carriers;
  }
  return [];
}

// A word that joins a number to the carrier named after it: "384756102938 from DHL", "… von DHL", "… par Colissimo".
export const JOINING_WORDS = 'from|with|by|via|von|vom|bei|mit|per|durch|par|chez|avec|por|con|da|de|di|du|van|door|bij|met|od|przez|z';
const NAMED_AFTER = new RegExp(String.raw`^[ \t]+(?:${JOINING_WORDS})[ \t]+(${NAME_WORD}(?:[ \t]+${NAME_WORD}){0,2})`, 'iu');

/** The carriers a joining word names right after a number: DHL in " from DHL and on its way". */
export function carriersNamedAfter(text: string): CarrierId[] {
  return carriersNamedFirst(NAMED_AFTER.exec(text)?.[1]?.split(/[ \t]+/) ?? []);
}

/**
 * Detection narrowed to the carriers a label names (`keywordNumberMatchInText`). A code that fits none of their rules
 * can fit a shape one of them gives only beside its name (`namedOnly`), as Airmee's six letters and digits: the name
 * then names that carrier.
 */
function namedDetection(number: string, carriers: readonly CarrierId[]): CarrierDetection {
  const detected = detectCarrierMatch(number, { inText: true });
  if (!carriers.length || detected.confidence === 'high') return detected;
  const fits = detected.candidates.filter((carrier) => carriers.includes(carrier));
  if (!fits.length) {
    const shaped = namedOnlyCarriers(number, carriers);
    if (shaped.length === 1) return { carrier: shaped[0]!, confidence: 'high', candidates: [shaped[0]!], preferred: [] };
    return shaped.length ? { carrier: 'unknown', confidence: 'low', candidates: shaped, preferred: [] } : detected;
  }
  const preferred = detected.preferred.filter((carrier) => fits.includes(carrier));
  const named = fits.length === 1 ? fits[0] : preferred.length === 1 ? preferred[0] : undefined;
  if (!named) return { ...detected, candidates: fits, preferred };
  return { carrier: named, confidence: 'high', candidates: [named, ...fits.filter((carrier) => carrier !== named)], preferred };
}

// A page's name: words in small letters joined by hyphens, then a short number. No carrier writes its number so.
const PAGE_NAME = /^[a-z]+(?:-[a-z]+)*-\d{1,3}$/;

// The number a tracking label introduces; null when a label introduces none and decides the text holds none.
function labelledNumberInText(raw: string): LabelledNumber | null | undefined {
  const labels = new RegExp(LABELLED_NUMBER);
  for (let match = labels.exec(raw); match; match = labels.exec(raw)) {
    const { bracketed, carrier, number, wide } = match.groups!;
    // Words the catalog names no carrier by are the message's ("Suivi de votre colis :",
    // "Suivi Commande :"): the search goes on from the label's next character.
    const bracketedName = bracketed !== undefined && !BRACKETED_LABEL.test(bracketed) ? bracketed : undefined;
    if ([carrier, bracketedName].some((name) => name !== undefined && !isKnownCarrierName(name))) {
      labels.lastIndex = match.index + 1;
      continue;
    }
    // Each later group holds a digit, but for the two capitals that close an S10 code: "RR 123 456 789 FR".
    const [first, ...rest] = number!.split(/\s/);
    const groups = [first!];
    for (const group of rest) {
      const digits = /\d/.test(group);
      if (!digits && !/^[A-Z]{2}$/.test(group)) break;
      groups.push(group);
      if (!digits) break;
    }
    const start = match.index + match[0].length - number!.length;
    // A number sign after a wide label is an order's: "Tracking information #1234567899".
    if (wide !== undefined && (raw.slice(match.index, start).includes('#') || !followsWideLabel(wide, raw.slice(start)))) {
      labels.lastIndex = match.index + 1;
      continue;
    }
    const end = start + groups.join(' ').length;
    if (ALTERNATIVE_NUMBER.test(raw.slice(end))) return null;
    // A sentence can end right after its number.
    const joins = groups.map((_, count) => groups.slice(0, count + 1).join('').replace(/[.-]+$/, ''));
    const claimed = joins.slice(1).reverse().find((joined) => detectCarrierMatch(joined).confidence === 'high');
    // A host name is no number, as a link's click domain puts one after its tracking word, nor is a page's name at a
    // link's end ("/help/track-your-parcel-2"), and a later label may still introduce one.
    if (!claimed && (isHostName(joins[0]!) || PAGE_NAME.test(joins[0]!))) continue;
    // A date printed in groups or with slashes, which end the token, or a year a month and day follow is no number either.
    const after = raw.slice(start);
    const datePrefix = YEAR_OF_DATE.exec(after)?.[0] ?? '';
    if (!claimed && (isDateToken(groups.join('.')) || isDateToken(/^\S*/.exec(after)![0]) || isDateToken(datePrefix)
      || MARKED_YEAR.test(after))) continue;
    // A phone number is no tracking number either, and a later label may still introduce one.
    if (!claimed && PHONE.test(groups.join(' ').replace(/[.-]+$/, ''))) continue;
    const grouped = groups.length > 1 && groups.every((group) => group.length <= 6) && joins.at(-1)!.length >= 8
      ? joins.at(-1) : undefined;
    const candidate = claimed ?? grouped ?? joins[0]!;
    if (candidate.length < 4 || isDateToken(candidate)) return null;
    if (!validTrackingNumberInText(candidate)) return null;
    // The label's carrier, between it and the number, or else the words on its line before it: "DPD tracking number:".
    const lineStart = raw.lastIndexOf('\n', match.index - 1) + 1;
    const name = carrier ?? bracketedName;
    const before = name !== undefined ? namedCarriers(name) : carriersNamedLast(raw.slice(lineStart, match.index));
    const carriers = before.length ? before : carriersNamedAfter(raw.slice(end));
    return { number: candidate, carriers };
  }
  return undefined;
}

// A carrier's name standing as its number's label, before a colon or alone on the line above it: "DPD: 01234567890128",
// as a shop's order table prints its carrier's column. The number is one unbroken token, so a phone line printed in
// groups, "DPD : 0800 …", introduces none.
const NAMED_NUMBER = new RegExp(
  String.raw`(?:(?<![\p{L}0-9'’&-])(?<name>${NAME_WORD}(?:[ \t]+${NAME_WORD}){0,2}?)[ \t]*[:：]`
  + String.raw`|(?:^|\n)[ \t]*(?<alone>${NAME_WORD}(?:[ \t]+${NAME_WORD}){0,2})[ \t]*\r?\n(?:[ \t]*\r?\n)?)[ \t]*`
  + String.raw`(?<number>(?=[A-Z]*\d)[A-Z0-9]{8,40})(?![\p{L}0-9_-]|[./][\p{L}0-9])`,
  'giu',
);
// A national phone number written whole: a 0 and eight to ten more digits.
const WHOLE_PHONE = /^0\d{8,10}$/;

/** The number's shape fits a carrier the text names: by its rules, or by a shape it gives only beside its name. */
function fitsNamedCarrier(number: string, carriers: readonly CarrierId[]): boolean {
  const detected = detectCarrierMatch(number, { inText: true });
  return [detected.carrier, ...detected.candidates].some((carrier) => carriers.includes(carrier))
    || namedOnlyCarriers(number, carriers).length > 0;
}

/**
 * A number after a carrier's name used as its label, read only when the number's shape fits a carrier the name
 * stands for: the name's own carrier, or one of its brand's networks for a brand such as DPD or GLS.
 */
function namedNumberInText(raw: string): LabelledNumber | undefined {
  const labels = new RegExp(NAMED_NUMBER);
  for (let match = labels.exec(raw); match; match = labels.exec(raw)) {
    const { name, alone, number } = match.groups!;
    labels.lastIndex = match.index + 1;
    const carriers = namedCarriers(name ?? alone!);
    if (carriers.length === 0 || WHOLE_PHONE.test(number!)) continue;
    if (!fitsNamedCarrier(number!, carriers)) continue;
    if (ALTERNATIVE_NUMBER.test(raw.slice(match.index + match[0].length))) return undefined;
    return validTrackingNumberInText(number!) ? { number: number!, carriers } : undefined;
  }
  return undefined;
}

// A line that starts with a carrier's name and ends with a number after a colon, whatever words stand between, as a
// marketplace's shipping email prints its delivery option: "FedEx Fulfilled by Example Shop - Standard Shipping: 123456789012".
const NAMED_LINE = new RegExp(
  String.raw`(?:^|\n)[ \t]*(?<head>${NAME_WORD}(?:[ \t]+${NAME_WORD}){0,2})(?![\p{L}'’&-])(?<between>[^\n:：]{0,80}?)[ \t]*[:：][ \t]*`
  + String.raw`(?<number>(?=[A-Z]*\d)[A-Z0-9]{8,40})[ \t.]*(?=\r?\n|$)`,
  'giu',
);
// Words that say the number after them is no tracking number: an order's, an invoice's, a customer's or an account's
// number, a phone number, or a price.
const NOT_TRACKING_WORDS = /(?<!\p{L})(?:order|commande|bestell|pedido|ordine|zam[oó]wieni|invoice|rechnung|factur|fattura|phone|tel|t[eé]l[eé]phone|telefon|hotline|fax|customer|kunde|client|account|konto|compte|iban|vat|tva|tax|steuer|amount|total|price|preis|prix)/iu;

/** A number ending a line that starts with a carrier's name, read only when the number's shape fits a carrier the name stands for. */
function namedLineNumberInText(raw: string): LabelledNumber | undefined {
  const lines = new RegExp(NAMED_LINE);
  for (let match = lines.exec(raw); match; match = lines.exec(raw)) {
    const { head, between, number } = match.groups!;
    lines.lastIndex = match.index + 1;
    const words = head!.split(/[ \t]+/);
    const carriers = carriersNamedFirst(words);
    if (carriers.length === 0 || WHOLE_PHONE.test(number!) || NOT_TRACKING_WORDS.test(`${head} ${between}`)) continue;
    if (!fitsNamedCarrier(number!, carriers)) continue;
    return validTrackingNumberInText(number!) ? { number: number!, carriers } : undefined;
  }
  return undefined;
}

// An entry that is a carrier's name and a number, either first, apart or glued: "DPD 01234567890128", "01234567890128DPD",
// "01234567890128 from DPD".
// A glued name ends where the number's first digit starts, and a number glued before a name ends on a digit.
const NAME_THEN_NUMBER = new RegExp(
  String.raw`^(?:(?<name>${NAME_WORD}(?:[ \t]+${NAME_WORD}){0,2})(?:[ \t]*[:#-][ \t]*|[ \t]+)(?<number>(?=[A-Z]*\d)[A-Z0-9]{8,40})`
  + String.raw`|(?<glued>\p{L}{2,20})(?<gluedNumber>\d[A-Z0-9]{7,39}))$`,
  'iu',
);
const NUMBER_THEN_NAME = new RegExp(
  String.raw`^(?:(?<number>(?=[A-Z]*\d)[A-Z0-9]{8,40})(?:[ \t]*[:#-][ \t]*|[ \t]+(?:(?:${JOINING_WORDS})[ \t]+)?)(?<name>${NAME_WORD}(?:[ \t]+${NAME_WORD}){0,2})`
  + String.raw`|(?<gluedNumber>[A-Z0-9]{7,39}\d)(?<glued>\p{L}{2,20}))$`,
  'iu',
);

/**
 * The number of an entry that is a carrier's name and that number and holds no number whole, read only when the
 * number's shape fits a carrier the name stands for: "01234567890128DPD" reads as DPD's 01234567890128.
 */
export function numberBesideName(input: string): TrackingInputMatch | undefined {
  if (detectCarrierMatch(input).confidence !== 'none') return undefined;
  for (const pattern of [NAME_THEN_NUMBER, NUMBER_THEN_NAME]) {
    const groups = pattern.exec(input)?.groups;
    if (!groups) continue;
    const named = numberOfNamed(groups.number ?? groups.gluedNumber!, namedCarriers(groups.name ?? groups.glued!));
    if (named) return named;
  }
  return undefined;
}

/** What detection makes of a number beside the carriers a name stands for; undefined when its shape fits none of them. */
export function numberOfNamed(number: string, carriers: readonly CarrierId[]): TrackingInputMatch | undefined {
  return carriers.length > 0 && !WHOLE_PHONE.test(number) && fitsNamedCarrier(number, carriers) && validTrackingNumberInText(number)
    ? { trackingNumber: number, source: 'text', ...namedDetection(number, carriers) } : undefined;
}
