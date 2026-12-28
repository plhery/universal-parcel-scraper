import type { Stage } from '../../core/status/index.js';
import { countryCode, usStateTimeZone } from '../../core/time/index.js';
import { englishHalf } from '../../core/status/english.js';
import { respelled } from '../../core/status/spelling.js';
import { TYPED_DAY } from '../../core/status/forecast.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { jtMexicoKey } from '../gzyl/jt-mexico-rows.js';
import { INPOST_NOTICE, inpostRelayedStage } from '../inpost/relayed.js';
import { yweRelayedStage } from '../ywe/status.js';
import statuses from './statuses.json' with { type: 'json' };

/** A row the map lists: one without a stage is a notice, and its note says why. */
export const ENTRIES: readonly { readonly wording: string; readonly stage?: string; readonly note?: string }[] = statuses.entries;
// The flight row names the day it is due to land: "航班起飞，预计航班落地时间(10.22)".
const LANDING_DAY = new RegExp(String.raw`^(航班起飞[，,] ?预计航班落地时间[(（])${TYPED_DAY}([)）])$`);
// The flight rows in Chinese then English name the booked day by its number, "预计11号航班", "The flight is scheduled for
// the 11th.", or with its month, "预计12/11号航班". The day becomes an ellipsis.
const BOOKED_DAY_ZH = new RegExp(String.raw`(预计)(?:${TYPED_DAY}号?|\d{1,2}[号日])`, 'gu');
const BOOKED_DAY_EN = /\b(the )\d{1,2}(?:st|nd|rd|th)\b/g;
// The page writes some accented letters as "?": "Din leverans ?r bokad med Early Bird.".
const ACCENTED = /[\u00C0-\u024F]/g;
// The Greek courier's rows open with its station, the row's place: "ABC DEF STATION Δημιουργία ΣΥ.ΔΕ.ΤΑ.". The page,
// in GBK, has no accented Greek letters and writes a space in their place ("Δημιουργ α"). Results leave out the courier's
// own system where a station stands, so a Greek row without one reads the same.
const GREEK_STATION = /^(?:[a-z]{2,8}(?: [a-z]{2,8}){0,3} station )?(?=\p{Script=Greek})/u;
const GREEK_ACCENTED = /[\u0386\u0388-\u038F\u0390\u03AA-\u03B0\u03CA-\u03CE]/gu;
// A US partner's facility named by its code: "Parcel received by ORD01.".
const FACILITY_CODE = /^(parcel received by )[a-z]{2,6}\d{1,3}\.$/;
// A line's rows name the country it sends the parcel to: "Pre-Shipment Info Sent To Norway", "Acceptance, Sent To Norway".
// A copy that drops the acceptance's comma reads the same.
const SENT_TO = /^(pre-shipment info|acceptance,?) +sent to (?:…|\p{L}[\p{L} .'-]{1,40})$/u;
// The same line's row naming the delivering carrier's reference: "Carrier Tracking Number: …".
const CARRIER_REFERENCE = /^carrier tracking number: ?(?:…|[^\s,;]{6,40})$/;
// GOFO's delivery in France, with where it left the parcel, its PIN and the door: "Delivered by Mailbox, PIN: No, Door NO: -. …",
// or without them and its contact line, as results show it: "Delivered by Mailbox.".
const GOFO_FR_DELIVERED = /^delivered by (?:[^,;]{1,60}, pin: ?[^,;]{1,20}, door no: ?[^;]{1,40}\. if you have any questions, please contact gofo fr\b.*|(?:mailbox|hand to recipient)\.)$/;
// USPS's round with the hour or the window it is expected in: "Out for Delivery, Expected Delivery by 9:00pm".
const PROMISED_ROUND = /^(out for delivery, expected delivery )(?:by|between \d{1,2}:\d{2} ?[ap]m and) \d{1,2}:\d{2} ?[ap]m$/;

/**
 * The key a row's `normalizeStatusWording` wording is mapped under: the flight's landing or booked day becomes an ellipsis,
 * J&T Express Mexico's towns, sites, courier and phone too, the Greek courier's station, a US partner's facility
 * code, a line's destination country, its carrier's reference, where GOFO left the parcel and the hours USPS promises too, and an
 * accented Latin letter the "?" the page can write in its place, an accented Greek one the space, so either spelling finds the row.
 */
export const huayaScanKey = (wording: string): string => jtMexicoKey(wording).replace(LANDING_DAY, '$1…$2')
  .replace(BOOKED_DAY_ZH, '$1…号').replace(BOOKED_DAY_EN, '$1…')
  .replace(FACILITY_CODE, '$1….')
  .replace(SENT_TO, (_row, kind: string) => `${kind === 'pre-shipment info' ? kind : 'acceptance,'} sent to …`)
  .replace(CARRIER_REFERENCE, 'carrier tracking number: …')
  .replace(GOFO_FR_DELIVERED, 'delivered by …, pin: …, door no: …. if you have any questions, please contact gofo fr（www.gofo.com/fr）')
  .replace(PROMISED_ROUND, '$1…')
  .replace(GREEK_STATION, '… station ').replace(ACCENTED, '?').replace(GREEK_ACCENTED, ' ');

// The line writes its steps in Chinese, then in an English that changes from one parcel to the next: "航班起飞，预计18号落地The
// flight has taken off and is expected to land on the 18th.", "… has departed, expected to land at 18". The Chinese decides.
const CHINESE_FIRST = /^([^a-z]*\p{Script=Han}[^a-z]*)[a-z][^\p{Script=Han}]*$/u;
/** The keys an entry's wording is found under: whole, by its Chinese half, and by its English half as results show it. */
const entryKeys = (wording: string): string[] => {
  const key = huayaScanKey(normalizeStatusWording(wording));
  const english = englishHalf(wording);
  return [CHINESE_FIRST.exec(key)?.[1], ...(english ? [english, respelled(english)].map((half) => huayaScanKey(normalizeStatusWording(half))) : [])]
    .filter((half) => half !== undefined);
};
// An entry's own wording comes before the half of another.
const wordingMap = <T>(of: (entry: (typeof ENTRIES)[number]) => T | undefined): Map<string, T> => {
  const pairs = ENTRIES.flatMap((entry) => { const value = of(entry); return value === undefined ? [] : [[entry.wording, value] as const]; });
  return new Map([...pairs.flatMap(([wording, value]) => entryKeys(wording).map((key) => [key, value] as const)),
    ...pairs.map(([wording, value]) => [huayaScanKey(normalizeStatusWording(wording)), value] as const)]);
};
const WORDINGS = wordingMap((entry) => entry.stage as Stage | undefined);
const NOTICES = wordingMap((entry) => (entry.stage ? undefined : entry.note));
/** What a map says of a row, by its `normalizeStatusWording` wording: whole, else by its Chinese half. */
const listed = <T>(map: ReadonlyMap<string, T>, wording: string): T | undefined => {
  const key = huayaScanKey(wording);
  return map.get(key) ?? map.get(CHINESE_FIRST.exec(key)?.[1] ?? '');
};

/**
 * Whether a row, by its `normalizeStatusWording` wording, is a notice the map lists without a stage, such as a
 * line's record of the delivering carrier's reference: it moves nothing, so it keeps the stage of the scan before it.
 */
export const isHuayaNotice = (wording: string): boolean => listed(NOTICES, wording) !== undefined || inpostRelayedStage(wording) === null;

/**
 * The stage Huaya Express's map gives a row, by its `normalizeStatusWording` wording, or InPost's or YWE's for a row copied from them.
 * A row's kind code, when it has one, groups many wordings and decides nothing.
 */
export function huayaStage(_code: string | null, wording: string): Stage | undefined {
  return listed(WORDINGS, wording) ?? inpostRelayedStage(wording) ?? yweRelayedStage(wording);
}

// DHL's sentences the tracker copies on the line into Germany, on DHL's wall clock where it scanned the parcel.
const DHL_SENTENCE = /^(?:the (?:international )?shipment\b|the instruction data for this shipment\b|unfortunately\b|the recipient could not be found\b)/i;
// DHL's rows from Germany before the parcel leaves for the destination country, and the shipment announced to it.
const DHL_GERMAN_ROW = /^the instruction data\b|\b(?:of origin|export parcel center|transported to the destination country|in transit to dhl)\b/i;

/** Whether a row is one the tracker copies from DHL, on DHL's wall clock. */
export const isHuayaDhlRow = (wording: string): boolean => DHL_SENTENCE.test(wording.trim());
/** Whether a DHL row is one from Germany, before the parcel leaves for the destination country. */
export const isHuayaDhlGermanRow = (wording: string): boolean => DHL_GERMAN_ROW.test(wording);

// The US delivery partner's rows name the country, the town and the partner's facility: "US, BENSENVILLE, ORD HUB".
// The destination carrier's label row at "US, SYSTEM, SYSTEM" names no town.
const US_PLACE = /^\s*US\s*,(?!\s*SYSTEM\s*,)[^,]*[A-Z][^,]*,/i;
// Another US partner's rows name the state alone: "US, IL", under its facility's code in the wording ("Parcel received by ORD01.").
const US_STATE = /^\s*US\s*,\s*([A-Z]{2})\s*$/;
// SpeedX's rows name the town, its state's code and its ZIP code: "Example Town, IL 60000".
const US_TOWN_ZIP = /^[^,]+,\s*([A-Z]{2}),?\s*\d{5}(?:-\d{4})?$/;
const US_LABEL = /\bshipping (?:label|order) created\b/i;
/**
 * Whether a row is a scan at a town of the United States with its ZIP code, as SpeedX's are, on the town's wall clock. The label
 * at such a place is made as the parcel is received in China, on the platform's clock, and stays on it.
 */
export const isHuayaUsTownScan = (content: string, place: string): boolean =>
  usStateTimeZone(US_TOWN_ZIP.exec(place.trim())?.[1]) !== null && !US_LABEL.test(content);
/** The zone of a row placed at a state of the United States alone, null for another place. */
export const huayaUsStateZone = (place: string): string | null => usStateTimeZone(US_STATE.exec(place)?.[1]);
/** Whether a row is a US delivery partner's, at a town or a state of the United States, on that place's wall clock. */
export const isHuayaUsRow = (place: string): boolean => US_PLACE.test(place) || huayaUsStateZone(place) !== null;

// The destination's carrier's rows the tracker copies under the country's code alone ("FR"), in its language: Colissimo's,
// PostNL's, Early Bird's. The tracker's own steps abroad under such a code are in Chinese ("航班落地，清关中" at "DE").
const COUNTRY_PLACE = /^\s*([A-Z]{2})\s*$/;
const HAN = /\p{Script=Han}/u;
/** Whether a row is the destination carrier's under a country's code other than China's, on that country's wall clock. */
export const isHuayaDestinationRow = (content: string, place: string): boolean => {
  const country = COUNTRY_PLACE.exec(place)?.[1];
  return country !== undefined && country !== 'CN' && countryCode(country) === country && !HAN.test(content);
};

// CTT Express's notices of a parcel it awaits, copied at the destination's code, Spain's or Portugal's: on Madrid's clock each
// comes an hour and a half after the receipt in China, on Beijing's hours before it. One without a place is the platform's
// own copy of the notice, at the second of its row for the order's data, so on its Beijing clock.
const CTT_EXPRESS_NOTICE = /\bpendiente de recepción en ctt express\b/i;
/** Whether a row is CTT Express's notice of a parcel it awaits under a country's code, on Madrid's clock wherever the parcel goes. */
export const isHuayaCttExpressNotice = (content: string, place: string): boolean => place.trim() !== '' && CTT_EXPRESS_NOTICE.test(content.normalize('NFC'));

// PostNL's scans on its lines beyond Europe, at "THE NETHERLANDS": each was written at the platform's next 4-hourly poll after
// its Dutch time.
/** Whether a row is one of PostNL's in the Netherlands, on the Netherlands' clock. */
export const isHuayaPostnlRow = (content: string, place: string): boolean => !HAN.test(content) && /^\s*the netherlands\s*$/i.test(place);

// The last mile's pickup and delivery on the line into Norway, which name no place.
const LAST_MILE_END = /^\s*(?:ready for pickup|delivered)\s*$/i;
/**
 * Whether a row is the delivering carrier's pickup or delivery without a place, on the destination's clock: on Beijing's,
 * a parcel would be ready in Norway before four in the morning and collected before six.
 */
export const isHuayaLastMileEnd = (content: string, place: string): boolean => !place.trim() && LAST_MILE_END.test(content);

// The Italian last mile's rows the tracker copies under the town and its province's code, as Poste Italiane writes
// them: "ROMA (RM)", "BENTIVOGLIO (BO)".
const PROVINCE_PLACE = /^\s*[A-Z][A-Z' .-]{0,60}\(([A-Z]{2})\)\s*$/;
const ITALIAN_PROVINCES = new Set(('AG AL AN AO AP AQ AR AT AV BA BG BI BL BN BO BR BS BT BZ CA CB CE CH CI CL CN CO CR CS CT CZ '
  + 'EN FC FE FG FI FM FR GE GO GR IM IS KR LC LE LI LO LT LU MB MC ME MI MN MO MS MT NA NO NU OG OR OT PA PC PD PE PG PI '
  + 'PN PO PR PT PU PV PZ RA RC RE RG RI RM RN RO SA SI SO SP SR SS SU SV TA TE TN TO TP TR TS TV UD VA VB VC VE VI VR VS '
  + 'VT VV').split(' '));
// Poste Italiane's own sentences, which it also gives at a postal centre it names no town for ("Centro Operativo Postale").
const ITALIAN_SENTENCE = /^\s*(?:[^,]{1,80},\s*)?(?:la spedizione è|consegna non andata a buon fine|in restituzione al mittente)(?:\s|$)/iu;
/**
 * Whether a row is the Italian last mile's: placed at a town and an Italian province's code, outside the tracker's
 * Chinese steps, or in one of Poste Italiane's sentences.
 */
export const isHuayaItalianRow = (content: string, place: string): boolean => {
  if (ITALIAN_SENTENCE.test(content)) return true;
  const province = PROVINCE_PLACE.exec(place)?.[1];
  return province !== undefined && ITALIAN_PROVINCES.has(province) && !HAN.test(content);
};

// The British last mile's rows the tracker copies with its office as their place, as Royal Mail names them: a mail
// centre ("<town> MC"), a delivery office ("<town> DO", or with its postcode district, "<town> EX40 DO"), a parcel
// sorting centre ("PSC <town>") or a parcel hub ("Princess Royal Parcel Hub").
const UK_OFFICE = /^\s*(?:PSC [A-Z][A-Za-z' .-]{1,40}|[A-Z][A-Za-z' .-]{0,40}(?: [A-Z]{1,2}\d[A-Z\d]?)? (?:MC|DO|(?:Parcel|Super) Hub))\s*$/;
/** Whether a row is placed at a British mail centre, delivery office, parcel sorting centre or parcel hub, outside the tracker's Chinese steps. */
export const isHuayaUkRow = (content: string, place: string): boolean => UK_OFFICE.test(place) && !HAN.test(content);

// GOFO's rows the tracker copies on its line into France, under the town ("Lille") and in GOFO's English, as GOFO
// France's own reply words them: the sorting centres, the regional depot, the round, the delivery and a failed one.
// The row repeats the town at the head of its wording ("LILLE, Arrived at …").
const GOFO_ROW = /^(?:arrived at sorting center|the package left sorting center|arrived at gofo regional destination facility|the driver is out for delivery|delivered by mailbox\b.*|delivery failed, type: .+)$/i;
/** Whether a row is one of GOFO's under a town, outside the tracker's Chinese steps, on the wall clock of the country GOFO delivers in. */
export const isHuayaGofoRow = (content: string, place: string): boolean => {
  const town = place.trim();
  if (!town || COUNTRY_PLACE.test(town) || HAN.test(town) || HAN.test(content)) return false;
  const head = `${town.toLowerCase()},`;
  const wording = content.trim().toLowerCase().startsWith(head) ? content.trim().slice(head.length).trim() : content.trim();
  return GOFO_ROW.test(wording);
};

// The delivering carrier's announcement of the parcel, copied at the destination's code after the receipt in China, and its clock: DAO's, An Post's
// and PostNL's. PostNL's records of an item it does not hold yet, or that names no country in its own feed, are on Amsterdam's clock,
// but for its processing record, on UTC there too (carriers/spring-gds/README.md): read so it follows the acceptance centre's scan.
const ANNOUNCEMENTS: ReadonlyMap<string, string> = new Map([['shipment created, awaiting registration', 'Europe/Copenhagen'],
  ['we have received information about your incoming item from the sender', 'Europe/Dublin'],
  ['the item is at the shippers warehouse', 'Europe/Amsterdam'],
  ['the item is pre-advised to postnl', 'Europe/Amsterdam'],
  ['the item is ready for shipment', 'Europe/Amsterdam'],
  ['the item is being processed', 'UTC']]);
/**
 * The clock of a delivering carrier's announcement or record of the parcel, copied at a country's code or without a place, which
 * names no place the parcel has been; undefined for any other row, the same words at a town included.
 */
export const huayaAnnouncementZone = (content: string, place = ''): string | undefined =>
  (!place.trim() || COUNTRY_PLACE.test(place) ? ANNOUNCEMENTS.get(normalizeStatusWording(content)) : undefined);

export const statusMap: CarrierStatusMap = { stage: huayaStage, gaps: [], gapNote: (_code, wording) => listed(NOTICES, wording) ?? (inpostRelayedStage(wording) === null ? INPOST_NOTICE : undefined) };
