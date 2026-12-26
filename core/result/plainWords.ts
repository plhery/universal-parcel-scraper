/** A carrier's words as plain text: some feeds hand on the HTML their web page shows, tags and entities included. */
import { englishHalf } from '../status/english.js';
import { transportForecast } from '../status/forecast.js';
import { trackingLanguageStage } from '../status/language.js';
import { respelled } from '../status/spelling.js';
import { normalizeStatusWording } from '../status/statusMap.js';
import { isRecord } from '../types.js';
import { statusKeyWords } from './statusKeys.js';

const NAMED: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  bull: '•', hellip: '…', euro: '€', trade: '™', rarr: '→', OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š', Yuml: 'Ÿ',
};
// HTML's names for U+00A1 to U+00FF, in order.
const LATIN = ('iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 '
  + 'ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml '
  + 'ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig '
  + 'ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute '
  + 'thorn yuml').split(' ');
const ENTITY = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]{1,7}));/gi;

function character(entity: string, decimal?: string, hex?: string, name?: string): string {
  if (name) return Object.hasOwn(NAMED, name) ? NAMED[name]! : LATIN.includes(name) ? String.fromCharCode(0xa1 + LATIN.indexOf(name)) : entity;
  const code = decimal ? Number(decimal) : Number.parseInt(hex!, 16);
  if (code === 9 || code === 10 || code === 13 || code === 160) return ' ';
  return code < 32 || (code >= 127 && code < 160) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? entity : String.fromCodePoint(code);
}

// The tags that dress a sentence, those that also part two of them first.
const BREAKING = 'br|p|div|li|ul|ol|table|tbody|thead|tr|td|th|h[1-6]|hr';
const ATTRIBUTES = String.raw`(?:\s+[a-z][\w:-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))+`;
const TAG = new RegExp(String.raw`<(/?)((${BREAKING})|a|abbr|b|big|center|em|font|i|img|label|small|span|strong|sub|sup|u)(${ATTRIBUTES})?\s*(/?)>`, 'gi');
// A link a feed's length limit cut in its address.
const CUT_LINK = /<a\s+[a-z][\w:-]*\s*=\s*(?:"[^"]*|'[^']*)$/i;

// Links the words announce and the page shows elsewhere, as DHL writes them and other carriers copy them: the destination
// post's tracker in brackets, and the delivering partner's, which its feed gives in a field of its own.
const DHL_TRACKER = /\s*\(homepage \/ online shipment tracking:[^()]*\)/gi;
const ANNOUNCED = new RegExp(String.raw`(?<=\S)(?:\s+You can check the delivery status here:|(?:\s+\.(?=Please))?\s*Please find more information here\.?`
  + String.raw`|\s+For further information on customs clearance, please go to\s*\.?)\s*$`, 'i');
// The marks DHL's template leaves around a flight's number: "departed on flight %LH1348%".
const TEMPLATE_FLIGHT = /%([A-Z\d]{2}\d{1,4})%/g;

// A row's copy in Chinese, or the same words again, that some trackers add in brackets, at times cut short: "Out for
// Delivery(中文:Out for Delivery)".
const COPY = /(?<=\S)\s*[(（]中文\s*[:：].*$/su;
// The clauses GOFO's and iMile's sentences keep when they have nothing to put in them, as their own feeds and the lines
// that copy them give them: "Delivered by Mailbox, PIN: No, Door NO: -.", "Delivered, Receiver Type:【】.", and the pickup
// point's name, address and telephone in "The parcel has been delivered to 【】. Please collect your parcel promptly at 【】 …".
const EMPTY_CLAUSE = /\s*,\s*(?:PIN\s*:\s*No|(?:Door No|Numéro de porte|Numero civico|Deurnummer)\s*:\s*-)\s*(?=[,.]|$)|(?<=\S)\s*[,，]\s*Receiver Type\s*[:：]\s*(?:【\s*】)?\s*\.?\s*$/gi;
const EMPTY_PICKUP = /\bThe parcel has been delivered to\s*(?:【\s*】)?\s*\.\s*(Please collect your parcel promptly) at\s*(?:【\s*】)?\s*(using your pickup code\.)(?:\s*If you have any questions, please contact the pickup point(?:\s*at\s*【\s*】\s*\.?)?\s*$)?/i;
// iMile's next site and its number for questions, when the sentence names none: "【Example DS】Parcel shipped to【】.", and
// the airport of an arrival agents write in Chinese.
const EMPTY_NAME = /(?:\s*\bto\s*|(?<=到达))【\s*】(?=\s*\.?\s*$)|(?<=[.!?])\s*If you have any questions, please contact\s*【\s*】\s*\.?\s*$/i;
// J&T Mexico's sentence about who received the parcel, when it names nobody; copies can have a lost character after it.
const EMPTY_RECIPIENT = /\s*La persona que recibió el envío\s*【\s*】\s*\.?(?:[?？\s]*(\p{L}))?/giu;
// An air agent's flight rows, whose day comes with a lost character after the month: "Flight ETD Dec? 10.".
const LOST_CHARACTER = /(\b(?:flight et[ad]|the flight has departed) [a-z]{3,9})[?？] ?(?=\d{1,2}\b)/gi;
// BUFFALO's record of a corrected delivery address, the old and the new one in braces.
const CORRECTED = /^(Client Correct the Information)\s*[:：].*$/is;
// The support line GOFO appends to a scan and its own page removes, in English or Spanish, or with its site in Europe.
// Copies cut its telephone short or lose it with the email address.
const CONTACT = String.raw`(?:\+?\(?\d[\d ().-]*\d|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)`;
export const GOFO_SUPPORT_LINE = new RegExp(String.raw`(?<=\S)\s*(?:For delivery issues (?:&|and) tracking support, contact GOFO(?: at)?|`
  + String.raw`Para problemas de entrega y soporte de seguimiento, comun[ií]quese con GOFO(?: al)?|`
  + String.raw`If you have any questions, please contact GOFO(?: [A-Z]{2})? ?[（(]www\.gofo\.com/[a-z]{2}[)）])(?: ${CONTACT}(?:,? (?:or|and|o|y) ${CONTACT})*)?[\s+().-]*$`, 'iu');
// GOFO's German sentence about its hotline, without the number: the way it was delivered comes before it in brackets.
const GERMAN_HOTLINE = /(?<=\S)\s*Bei Problemen oder Beschwerden (?:wenden Sie sich bitte an unsere Kundenservice-Hotline unter|rufen Sie bitte unsere Hotline an)\s*\.?\s*$/i;
const GERMAN_METHOD = /\b(Die Zustellart ist) 【([^【】]{1,60})】\s*\./i;
// InPost's farewell after "Delivered.", which copies can follow with the locker.
const FAREWELL = /(?<=[^\s.,])[.,]*\s*The journey of the parcel from the Sender to the Recipient has ended,.*?(?=$|\s\S+【)/is;
// The number of a list iMile leaves ahead of a center's name: "【1) Example Center】Arrived.".
const LIST_NUMBER = /(?<=^|[【\s])\d{1,2}\) (?=\p{Lu}[\p{L} .'-]{0,40} Center(?:$|[】.,]))/giu;
// Sentences whose office, day or carrier is missing, as Royal Mail's in the lines that copy them, and an American
// hub's and a Uruguayan depot's receipts without who gave it.
const CUT_ENDING = /(?<=^(?:Due to be delivered today|Delivered|Accepted)) (?:by|at|on)$|(?<=^(?:Arrival|Redirected|In Transit - Shipment is forwarded)) to$/;
const NO_GIVER = /(?<=^Parcel received )by (?=in [A-Z]{3}\d{2}\b)|(?<=^Tu paquete fue recibido )por (?=en: \S)/;
// A reason that is missing: DHL's cancelled reroute in its two languages, and UniUni's failed delivery.
const NO_REASON = /\s+(?:due to|because of)\s*(?=\.\s|\.?$)|(?<=\bwurde )aufgrund (?=storniert\b)/gi;
// SF Express's flight between airports it leaves out, with the code of its site at the one between them.
const NAMELESS_FLIGHT = /【a flight from to , with a stopover at ([A-Z]{3})(?:\d{2})?R? 】\s*(?=and\b)/;
// 17FEIA's and DTDC's rows with their own clock written again after the words, and DTDC's way between a hub and itself.
const OWN_CLOCK = /(?:(?<=^(?:Export cleared & released|Arrived at customs clearance)\.|^Shipment is out for Delivery)|(?<=^Pick up done) on) \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const ONE_HUB = /^(On its way) between (\S.*) and \2$/;
// A wording given twice, as a provider joins a status and its scan: "In transit. In transit", "Delivered, DELIVERED".
const SAID_TWICE = /^(\p{L}[^.,]{3,60})\. \1$|^(delivered), \2$/iu;
// The mark of a footnote on the carrier's page, and 17TRACK's of the clock a flight is on, at the end of the words.
const PAGE_MARK = /(?<=\S)\s*(?:\(\*\)|\[Local time\])$/i;
// CTT Express's titles, and Posti's, glued to the sentence after them in the lines that copy them, and CTT Express's own
// sentences without a space between: "Reparto fallido,Lo sentimos.No hemos podido…".
const GLUED_TITLE = /^(Manifestado|Delegación de tránsito|En reparto|Pendiente de recepción en CTT Express|Enviado|Entregado|Reparto fallido|Incidencia en el reparto|The item is in (?:sorting|transport)),(?=[A-Z])/;
const GLUED_SENTENCE = /(?<=\bLo sentimos|\btu envío)\.(?=(?:No|Te) )/g;
// China Post's labels as Track123 gives them, with their English in the brackets of the place, at times cut short, after the
// country abroad or ahead of the town: "邮件到达处理中心【GB Arriyal at Processin】", "出口清关完成【Customs Clearance Completed【深圳】】".
const ENGLISH_ECHO = /^(邮件(?:到达|离开)处理中心|(?:出口|目的国)清关完成)【(?:([A-Z]{2}) )?(?:Arri[vy]al at Processin(?:g Center)?|Departure from Proc|(?:(?:Export|Import) )?Customs Clearance Completed)(【[^【】]+】)?】$/;
// The same after a delivery, whose town stays: "已妥投【GB EXAMPLE TOWN DELIVERED】".
const DELIVERED_ECHO = /(?<=^已妥投【[^【】]{1,80}) DELIVERED(?=】$)/;
// JD's sentences as a provider gives them, cut from the first 【 to the last 】: the site left and the next one, the place of
// the delivery, the one who collected, and on the long haul the town passed and the stop the distance is to, as the whole
// sentence of other copies shows ("当前位于【…】，距离下一站【…】123KM"). The telephone is cut or masked with its label left.
const JD_PARCEL = '您的(?:生鲜|医药冷链)?快件已';
const JD_CUT: ReadonlyArray<readonly [RegExp, string]> = [
  [new RegExp(`^(${JD_PARCEL}离开)的路上$`, 'u'), '$1'],
  [new RegExp(`^(${JD_PARCEL}送达)至$`, 'u'), '$1'],
  [new RegExp(`^(${JD_PARCEL})由(?=揽收完成$)`, 'u'), '$1'],
  [/^(正在长途运输中，)当前位于(?=\d+KM。?$)/u, '$1距离下一站'],
  [/^(京东快递已收取件.*！)如有疑问请随时拨打$/su, '$1'],
  [/(?<=！）)您也可以随时拨打$/u, ''],
];
const MASKED_PHONE = /(?:[，,]?\s*(?:联系|快递员|营业部)?电话[：:]\s*\*{6,}\s*)+(?=([\p{L}\d])?)/gu;
// The notes of North Macedonia's post, which its service writes in seven-bit letters: a symbol stands for each č, š and ḱ.
const SEVEN_BIT_NOTE = /^(?:Pratkata (?:se prima|e stavena) .*|Pristignata vo Naizmeni.*|Za isporaka na \{alter|Ispora~ana)$/i;
const SEVEN_BIT_LETTERS: Readonly<Record<string, string>> = { '~': 'č', '!': 'č', '{': 'š', '}': 'ḱ' };
// What an empty field leaves at the end of a sentence: a comma, or a full stop apart from its word. An ellipsis stays.
const BAD_ENDING = /(?<=[^\s.,])(?!\s*\.{3,}$)(?:[\s,.]*,[\s,.]*|\.?\s+\.[\s.]*)$/;
// Lines' wordings with a letter wrong or cut off, or with a shorthand: iMile's delivery station, NZ Post's event code
// left ahead of its sentence, and Ekart's label ahead of a round's outcome and its mark of a return.
const MISSPELT: ReadonlyArray<readonly [RegExp, string]> = [
  [/^ustoms Clearance in Progress$/, 'Customs clearance in progress'],
  [/^begin cleance$/, 'Customs clearance started'],
  // YWE's hub by its code, in its own words for one it leaves unnamed: "Parcel received by DFW01."
  [/^(Parcel received by) [A-Z]{3}\d{2}(?=\.?$)/, '$1 Transit Facility'],
  [/(?<=^(?:【[^【】]{1,60}】 ?)?)back to ds(?=\.?$)/i, 'Back at the delivery station'],
  [/^(?:Hldfr8|Redel) item(?= has been )/i, 'Item'],
  [/^Unsuccessful Undelivered(?=\. \(Rescheduled to: )/, 'Not delivered'],
  [/^Unsuccessful (?=Unable to attempt delivery\b|Delivery attempt failed\b)/, ''],
  // CNE's sorting machine, with its number and its own reason in Chinese, or nothing, in brackets.
  [/^(Sorting failed)(?: ?\[[^[\]]*\])+$/, '$1'],
  [/^Marked RTO: ORDER_REJECT$/, 'Return to the seller: order refused'],
  // A last mile's delivery with its system's key for how it was made, and its record of the proof, in YunExpress's copies.
  [/^Delivered,handed_to_customer$/, 'Delivered, handed to customer'],
  [/^Delivered,pod_upload$/, 'Delivered, proof of delivery uploaded'],
  // The heading iMile gives its wrong-address reasons in English and Spanish, which its Italian leaves out.
  [/^(?:WA-(?=Incorrect\b)|DI-(?=\p{Lu}\p{Ll}))/u, ''],
  // An empty field in BUFFALO's rows, and a Greek courier's system where its other rows name a station.
  [/(?<=\.) Site: NULL$/, ''],
  [/^WEB API STATION (?=\p{Script=Greek})/u, ''],
  [/^(Departed from pro carrier hub)\. Departed from hub$/, '$1'],
  [/(?<=\bRaison : \S[^.:]*\p{Ll})(?=Mesure : \S)/u, '. '],
  [/^(Customs released),(?=Awaiting departure on flight\b)/, '$1, '],
  [/(?<=\bFlight Schedule ET[AD])【】(?=\d)/g, ' '],
  // Vinted Go's French for either gender: "Le colis est en chemin vers le/la point relais".
  [/(?<=\bvers )le\/la(?= consigne\b)/, 'la'],
  [/(?<=\bvers )le\/la(?= point relais\b)/, 'le'],
  // The leg of a UPU event, as the postal systems write it: "Receive item at office of exchange (Inb)".
  [/ \(Otb\)$/, ' (outbound)'],
  [/ \(Inb\)$/, ' (inbound)'],
];
// ePost Global's hand-over, which names the partner by the lane it bought: "In transit to RM48 DDP tracking #: …".
const LANE = /^(In transit (?:to|via)) (\S[^#:]{0,60}?) tracking ?#: *(?=\S+$)/;
const LANE_PARTNERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^GLS ?EU\b/, 'GLS'], [/^DPD EU\b/, 'DPD'], [/^(?:RM ?\d{2}|ROYAL ?MAIL)\b/, 'Royal Mail'], [/^Post ?NL\b/i, 'PostNL'], [/^MAERSK\b/, 'Maersk'],
  [/^MAIL ?AMERICAS\b/, 'MailAmericas'], [/^ARAMEX\b/, 'Aramex'],
];
// The day of a flight as agents write it: "the 21th", "December 3th", "November 9st".
const ORDINAL = /\b(\d?)(\d)(?:st|nd|rd|th)\b/g;
// Sagawa's arrow ahead of each step ("⇒配達完了"), a quote doubled for a database ("l''expéditeur") and a mark for a note
// the page has at its foot ("Example *").
const STEP_ARROW = /^[↓⇒]\s*(?=\p{Script=Han})/u;
const DOUBLED_QUOTE = /(?<=\p{L})''(?=\p{L})/gu;
const FOOTNOTE = /^([^*]*\S)\s+\*$/;
const ORDINAL_ENDING: Readonly<Record<string, string>> = { 1: 'st', 2: 'nd', 3: 'rd' };

/**
 * A carrier's words without HTML: entities read once, the tags that dress text taken out and a break read as a space.
 * Anything else in angle brackets is the carrier's own ("<Route Diversion>", or a country as "<BR>"), and so is an "&"
 * that opens no entity. A link the words only announce goes with its announcement, and so do a copy of the words, a clause
 * with nothing in it, a masked telephone, the address a correction names and what a line adds for its own sake: a support
 * line, a farewell. A sentence cut in its middle keeps what it says, and ends with its last word or one full stop. A
 * status key two systems send for words is read in words.
 */
export function plainWords(text: string): string {
  let words = statusKeyWords(text) ?? text;
  if (/[<&]/.test(text)) {
    const decoded = text.replace(ENTITY, character);
    const read = decoded.replace(TAG, (tag, closing: string, name: string, breaking?: string, attributes?: string, closed?: string) =>
      (closing || attributes || closed || name === name.toLowerCase() || new RegExp(`</${name}\\s*>`, 'i').test(decoded) ? breaking ? ' ' : '' : tag))
      .replace(CUT_LINK, '');
    // A pickup point's lines stay lines.
    if (read !== text) words = read.replace(/[^\S\n]+/g, ' ').trim();
  }
  words = words.replace(DHL_TRACKER, '').replace(ANNOUNCED, '').replace(TEMPLATE_FLIGHT, '$1').replace(LOST_CHARACTER, '$1 ')
    .replace(COPY, '').replace(EMPTY_CLAUSE, '').replace(EMPTY_PICKUP, '$1 $2').replace(EMPTY_NAME, '')
    .replace(EMPTY_RECIPIENT, (_, next?: string) => (next ? ` ${next}` : '')).replace(CORRECTED, '$1')
    .replace(GOFO_SUPPORT_LINE, '').replace(GERMAN_HOTLINE, '').replace(GERMAN_METHOD, '$1 $2.')
    .replace(FAREWELL, '.').replace(LIST_NUMBER, '').replace(CUT_ENDING, '').replace(NO_GIVER, '').replace(NO_REASON, '').replace(OWN_CLOCK, '')
    .replace(NAMELESS_FLIGHT, 'a flight with a stopover at $1 ').replace(ONE_HUB, '$1 within $2').replace(SAID_TWICE, '$1$2').replace(PAGE_MARK, '')
    .replace(GLUED_TITLE, '$1. ').replace(GLUED_SENTENCE, '. ').replace(DELIVERED_ECHO, '')
    .replace(ENGLISH_ECHO, (_, label: string, country?: string, town?: string) => label + (town ?? (country ? `【${country}】` : '')));
  words = JD_CUT.reduce((text, [pattern, reading]) => text.replace(pattern, reading), words)
    .replace(MASKED_PHONE, (_, next?: string) => (next ? '，' : ''));
  if (SEVEN_BIT_NOTE.test(words)) words = words.replace(/[~!{}]/g, (symbol) => SEVEN_BIT_LETTERS[symbol]!);
  words = words.replace(LANE, (_, leg: string, lane: string) =>
    `${leg} ${LANE_PARTNERS.find(([pattern]) => pattern.test(lane))?.[1] ?? lane}, tracking number `);
  words = words.replace(STEP_ARROW, '').replace(DOUBLED_QUOTE, "'").replace(FOOTNOTE, '$1');
  words = words.replace(BAD_ENDING, (ending) => (ending.includes('.') ? '.' : ''))
    .replace(ORDINAL, (_, tens: string, digit: string) => tens + digit + ((tens === '1' ? undefined : ORDINAL_ENDING[digit]) ?? 'th'));
  return withoutBrackets(MISSPELT.reduce((text, [pattern, reading]) => text.replace(pattern, reading), respelled(words)));
}

// A name in 【】, as Chinese systems set a depot's within a sentence: "The shipment has arrived at【Example Center】".
const BRACKETED_NAME = /\s*【\s*([^【】]*?)\s*】\s*/gu;
// The same after the word that leads to it, in English, Portuguese and Spanish.
const NAME_WITHIN = /(?<=\b(?:about|at|by|distribution|for|from|in|is|near|on|place|site|to|para|operador|a|de)\s*)【\s*[^【】\s][^【】]*】/giu;

/**
 * A sentence in Latin letters without the 【】 around the names in it, when a word leads to each of them. A name that opens
 * the words, or stands between two of them, keeps its own: the maps of the lines that word their scans so read it by them.
 */
function withoutBrackets(words: string): string {
  if (!words.includes('【') || /[【】]/u.test(words.replace(NAME_WITHIN, ''))) return words;
  const around = words.replace(BRACKETED_NAME, ' ');
  if (/\p{Script=Han}/u.test(around) || !/\p{Script=Latin}{2}/u.test(around)) return words;
  return words.replace(BRACKETED_NAME, ' $1 ').replace(/\s*[,，]\s*(?=\p{L})/gu, ', ').replace(/\s+(?=[.,;:!?)。，；：！？）]|$)/gu, '').trim();
}

// What a step says in Chinese, which a person's or a site's name beside English words does not: "Signed by the recipient (张三)".
const CHINESE_STEP = /[已待催]|中(?![心国转])|途中|完成|成功|进口|出口|起飞|落地|抵达|到达|离开|放行|清关|报关|提货|揽收|查验|取件|发车|收到|起运|交仓|交航|延误|扫描|签收|派送|预报|预计|准备|转运|运输/;
// English, or a carrier's own French, with the step in Chinese right after it: "Package received at warehouse到达收货点", "… local.,运输途中".
const CHINESE_AFTER = /^(\p{Script=Latin}[^\p{Script=Han}【】[\]]*?(?:[.!?]|\p{Ll}{4}))[,，]?\p{Script=Han}[^\p{Script=Latin}]*$/u;
const NAMES_NUMBER = /\b(?:tracking|reference) number\b/i;
// The scan's place again in square brackets at the end of its words, as HYWL and Jetspeed write it: "Departure from [Shenzhen]".
const PLACE_AGAIN = /^(.*[^\s:：])\s*\[\s*([^[\]]+?)\s*\]$/su;
// The place after four dashes, as Ship24 joins it to YunExpress's scans: "NOA received----EXAMPLE CITY, GB".
const DASHED_PLACE = /(?<=[^\s-])----(?=[^\s-])[^:：]+$/;
const LEADS_TO_PLACE = /(?<!\p{L})(?:at|by|from|in|near|to|a|al|de|da|do|em|en|na|no|para|à|vers)$/iu;

/**
 * The half of a row in Latin letters that a line words in Chinese too, when it says the scan's stage by itself, or nothing
 * but the day a flight or a ship is expected, which has none (`transportForecast`).
 */
function englishAlone(words: string, stage: string | null | undefined): string | undefined {
  const half = words.length <= 1_000 && CHINESE_STEP.test(words) && !NAMES_NUMBER.test(words) ? englishHalf(words) ?? CHINESE_AFTER.exec(words)?.[1] : undefined;
  // After Chinese, words in small letters: a ship's name in capitals is no translation.
  if (!half || !(/\p{Ll}{3}/u.test(half) || /^[A-Z]/.test(words))) return undefined;
  const shown = plainWords(half);
  return trackingLanguageStage(shown) === (stage || undefined) || transportForecast(normalizeStatusWording(shown)) ? shown : undefined;
}

/**
 * A scan's words as results show them beside its stage and its place: plain, in English alone when a line words the row in
 * Chinese and in English, and without the place a second time in brackets or after dashes. Words read once stay as they are,
 * so a consumer can read its stored rows by a newer version's rules each time it shows them.
 */
export function scanWords(description: string, stage?: string | null, place?: string | null): string {
  const plain = plainWords(place ? description.replace(DASHED_PLACE, '') : description);
  const words = englishAlone(plain, stage) ?? plain;
  const [, rest, name] = PLACE_AGAIN.exec(words) ?? [];
  if (!rest || !place || name!.toLowerCase() !== place.trim().toLowerCase()) return words;
  return LEADS_TO_PLACE.test(rest) ? `${rest} ${name}` : rest;
}

const RESULT_WORDS = ['last_status_text', 'sender_name', 'receiver_name', 'receiver_address', 'signed_by', 'courier_name', 'delivery_note', 'pickup_point', 'service_name', 'waiting_reason', 'shipping_partner'];
const SCAN_WORDS = ['original_description', 'location'];

function read<T extends object>(value: T, fields: readonly string[]): T {
  let changed: Record<string, unknown> | undefined;
  for (const field of fields) {
    const text = (value as Record<string, unknown>)[field];
    if (typeof text !== 'string') continue;
    const words = plainWords(text);
    if (words !== text) (changed ??= {})[field] = words;
  }
  return changed ? { ...value, ...changed } : value;
}

function readScan<T extends object>(value: T): T {
  const scan = read(value, SCAN_WORDS) as T & { description?: unknown; location?: unknown; stage?: unknown };
  if (typeof scan.description !== 'string') return scan;
  const text = (field: unknown) => (typeof field === 'string' ? field : null);
  const description = scanWords(scan.description, text(scan.stage), text(scan.location));
  return description === scan.description ? scan : { ...scan, description };
}

/** An answer whose words, and its scans', are plain text. */
export function withPlainWords<T extends object>(result: T): T {
  const answer = read(result, RESULT_WORDS) as T & { events?: unknown; planned_events?: unknown };
  const scans = (list: unknown) => Array.isArray(list) ? list.map((scan: unknown) => (isRecord(scan) ? readScan(scan) : scan)) : list;
  return { ...answer, ...(answer.events ? { events: scans(answer.events) } : {}),
    ...(answer.planned_events ? { planned_events: scans(answer.planned_events) } : {}) };
}
