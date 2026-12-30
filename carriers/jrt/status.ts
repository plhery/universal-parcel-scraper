import type { Stage } from '../../core/status/index.js';
import { englishHalf, statusWordings } from '../../core/status/english.js';
import { TYPED_DAY } from '../../core/status/forecast.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { isHualeiUpsRow } from '../gzyl/gofo-rows.js';
import { isJtMexicoRow, jtMexicoKey } from '../gzyl/jt-mexico-rows.js';
import { imileLabelledStage } from '../imile/status.js';
import { INPOST_NOTICE, inpostRelayedStage } from '../inpost/relayed.js';
import { isUspsMissingMail, MISSING_MAIL_NOTE } from '../usps/status.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);
// A row that names a flight's day, `~` in it for the day as JRT's staff type it: "12.23", "12/23", "12-23", "2026/12/23",
// "12月23日", and before 号 the day of the month alone. The layout changes from one week to the next.
const dayRow = (row: string): RegExp => new RegExp(row.replace(/~(?=\(?号)/g, String.raw`(?:${TYPED_DAY}|\d{1,2})`).replaceAll('~', TYPED_DAY));
// The airport row names the day of the booked flight in both halves.
const FLIGHT_DAY = dayRow(String.raw`^(货物已交机场,预计)~(号的航班 goods delivered to airport, scheduled on flight of the )\d{1,2}(?:st|nd|rd|th)$`);
// Its later wording waits for that flight: "等待23号的航班起飞 … pending departure on the flight on the 23rd.", also without 的.
const AWAITED_FLIGHT_DAY = dayRow(String.raw`^(货物已交机场,等待)~(号的?航班起飞 goods have been delivered to the airport, pending departure on the flight on the )\d{1,2}(?:st|nd|rd|th)\.?$`);

// So does the export clearance row, in both halves: "等待27号航班起飞 … on flight of the 27th".
const CLEARED_FLIGHT_DAY = dayRow(String.raw`^(报关已放行等待)~(号航班起飞 customs released,awaiting departure on flight of the )\d{1,2}(?:st|nd|rd|th)$`);

// The English row of a booked flight names its day, sometimes with a question mark for the space ("November?3"), and
// so does the row of its departure: "Flight is expected to depart on May 3".
const TAKE_OFF_DAY = /^(flight is expected to (?:take off|depart) on )[a-z]+[ ?]{1,2}\d{1,2}$/;

// The newer English rows name the flight's days as month.day: "expected to depart on 10.27 and land on 10.27",
// and so does a delayed connecting flight: "Sorry, the second flight has been delayed and is expected to 11.12 land".
const FLIGHT_DATES = dayRow(String.raw`^(the flight is expected to depart on )~( and land on )~$`);
// It can name the departure day alone: "The flight is expected to depart on 11.17", or as month-day: "Parcel scheduled for
// flight departure on 01-02".
const DEPARTURE_DATE = dayRow(String.raw`^(the flight is expected to depart on )~$`);
const SCHEDULED_DEPARTURE = dayRow(String.raw`^(parcel scheduled for flight departure on )~$`);
// The landing day reads the same as `respelled` words it: "… is expected to land on 11.12".
const LANDING_DATE = dayRow(String.raw`^(the flight has departed and is expected to |sorry, the second flight has been delayed and is expected to )(?:~ land|land on ~)$`);

// On the line into the United States JRT books the flight by its month and day alone: "10/22号航班".
const BOOKED_FLIGHT = dayRow(String.raw`^~(号航班)$`);
// So do its rows at the port of departure, the day with its year, "货物到达口岸，预计2026/11/17号航班起飞",
// or as month.day, "预计11.11号航班飞", also without its last character, "预计12.1号航班".
const PORT_FLIGHT_DAY = dayRow(String.raw`^货物到达口岸[，,] ?预计~号航班起飞$`);
const EXPECTED_FLIGHT_DAY = dayRow(String.raw`^(预计)~(号航班)飞?$`);
// The flight's day as the airline's site last gave it: "航司官网更新预计12.21航班".
const AIRLINE_FLIGHT_DAY = dayRow(String.raw`^(航司官网更新预计)~(号?航班)$`);

// The English rows of a booked flight name its departure and arrival days: "Estimated departure is October 23th".
const ESTIMATED_DAY = /^(estimated (?:departure|arrival date) is )[a-z]+ \d{1,2}(?:st|nd|rd|th)$/;

// The bilingual row of a booked flight names its day in both halves: "预计10.29航班/Flight scheduled for October 29th",
// or "预计11.21航班/Scheduled flight on November 21st".
const SCHEDULED_FLIGHT = dayRow(String.raw`^(预计)~(航班\/(?:flight scheduled for|scheduled flight on) )[a-z]+ \d{1,2}(?:st|nd|rd|th)$`);
// So does the row of the flight the parcel is loaded for, the day as month and day: "预计配载航班11月11日,Expected flight on November 11th".
const LOADED_FLIGHT = dayRow(String.raw`^(预计配载航班)~[,，] ?(expected flight on )[a-z]+ \d{1,2}(?:st|nd|rd|th)$`);
// Its English half also comes alone, the month cut short: "Expected flight on Nov. 20th".
const EXPECTED_FLIGHT = /^(expected flight on )[a-z]{3,9}\.? ?\d{1,2}(?:st|nd|rd|th)$/;
// Another wording of it names the day as month-day, then by the month's name, the outer bracket left open:
// "预计配载11-26航班（Estimated flight departure time (ETD:November 26)".
const ETD_FLIGHT = dayRow(String.raw`^预计配载~航班[（(] ?estimated flight departure time \(etd: ?[a-z]{3,9}\.? ?\d{1,2}(?:st|nd|rd|th)?\)[）)]?$`);
// Its English half also comes alone, with a space before the bracket closes: "Estimated flight departure time (ETD:December 5 )".
const ETD_ENGLISH = /^(estimated flight departure time \(etd: ?)[a-z]{3,9}\.? ?\d{1,2}(?:st|nd|rd|th)? ?(\))$/;
// GOFO's delivery on the line into the United States can carry its support line, which names a phone number:
// "Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at …".
const GOFO_SUPPORT = /^(delivered, door\/yard\. for delivery issues & tracking support, contact gofo at)(?: .*)?$/;
// The destination's customs release names the day of the expected hand-over to the warehouse: "已清关放行，预计11/27号交仓".
const RELEASED_HANDOVER_DAY = dayRow(String.raw`^已清关放行[，,] ?预计~号交仓$`);
// On the line into Canada the hand-over to the delivering courier names it: "Your package has been handed over to the courier Example".
const HANDED_TO_COURIER = /^(your package has been handed over to the courier )\S.*$/;
// DHL's record of the recipient's choice of another address names it: "The recipient has selected a new one-time delivery address: …".
const NEW_ADDRESS = /^(the recipient has selected a new one-time delivery address: )\S.*$/;
// USPS's round on the line into the United States names its delivery window: "Out for Delivery, Expected Delivery by 9:00pm".
const DELIVERY_WINDOW = /^(out for delivery, expected delivery )(?:by \d{1,2}:\d{2} ?[ap]m|between \d{1,2}:\d{2} ?[ap]m and \d{1,2}:\d{2} ?[ap]m)$/;

// On the line into Mexico the booked flight is in Spanish, naming the destination and the day:
// "Se espera que el vuelo salga hacia México el 3 de noviembre". The flight then names the destination.
const SPANISH_FLIGHT = /^(se espera que el vuelo salga hacia )[^\d…]{1,40}?( el )\d{1,2} de [a-z]+$/;
const FLIGHT_EN_ROUTE = /^(the flight is en route to the airport in )[^\d…]{1,40}$/;
// The parcel on its way to the destination: "During transportation to Spain".
const TRANSPORTED_TO = /^(during transportation to )[^\d…]{1,40}$/;
// JRT's own row of the goods sent on to a place it names in Chinese, "货物发往示例港", besides the airport's and Hong Kong's rows, listed whole.
const SENT_TO = /^(货物发往)(?!(?:机场|香港)$)[\u3400-\u9fff]{1,8}$/;
// On its road line to Europe, the entry into the European Union names the country and town in Chinese: "已入欧盟，<country><town>".
const ENTERED_EU = /^(已入欧盟[，,] ?)[\u3400-\u9fff]{1,16}$/;
// Before that, the queue at the Latvian border, with the truck's number in it, the holidays abroad that slow it and the days it
// expects to wait: "拉脱维亚边境，排队待进入欧盟，目前排12号，因国外圣诞节假期，预计需排队2--3天".
const BORDER_QUEUE = /^拉脱维亚边境[，,] ?排队待进入欧盟(?:[，,] ?目前排(\d{1,5})号)?(?:[，,] ?(因国外圣诞节假期))?(?:[，,] ?预计需排队(\d{1,2})(?:-{1,2}(\d{1,2}))?天)?$/;
// Before that, a row can name only the town in Kazakhstan the parcel has reached, after the country: "哈萨克斯坦<town>".
const KAZAKH_TOWN = /^(哈萨克斯坦)[\u3400-\u9fff]{2,8}$/;
// After Kazakhstan, a row can name only the region of Russia, then of Belarus, the parcel has reached: "俄罗斯<region>州". The
// map lists some with their English name; any other is shown as written. A row that tells of customs or a border names no region.
const ROAD_REGION = /^(白?俄罗斯)(?!.*(?:海关|清关|边境))[\u3400-\u9fff]{1,12}(?:州|洲|区|共和国)$/;
const LISTED = new Set(statuses.entries.map(({ wording }) => wording));
// The delivering network's station that has the parcel, named in brackets: "Delivery, Your order has arrived at 【…】".
const STATION_ARRIVAL = /^(delivery, your order has arrived at ?【)[^【】]{1,40}(】)$/;

// A delayed flight names its new day in both halves: "航班延误，预计11/1号飞出 Flight delayed, estimated departure on Nov 1.",
// sometimes with the month's full stop for the space ("Oct.24.").
const DELAYED_FLIGHT = dayRow(String.raw`^(航班延误[，,] ?预计)~(号飞出 flight delayed, estimated departure on )[a-z]{3,9}(?:\. ?| )\d{1,2}(?:st|nd|rd|th)?\.?$`);
// A cancelled cargo flight names the day of the one the goods are moved to, month/day, in both halves: "货机故障临时取消，
// 航班延误至12/7补运，… The cargo flight was temporarily cancelled due to aircraft malfunction. Shipment will be rescheduled
// for transport on 12/7. …".
const CANCELLED_FLIGHT = dayRow(String.raw`^(货机故障临时取消，航班延误至)~(补运，给您带来不便，敬请谅解！ ?the cargo flight was temporarily cancelled due to aircraft malfunction\. shipment will be rescheduled for transport on )~(\. we apologize for any inconvenience caused!)$`);

// USPS's request to look for the parcel names its number, and USPS's sentence can follow it after an arrow.
const MISSING_MAIL_ID = /^(missing mail search request initiated, missing mail search request id ).*$/;

/** Whether a row is one J&T Express Mexico wrote that the tracker copies, on J&T's clock in Mexico. */
export const isJrtJtMexicoRow = isJtMexicoRow;

/** The key a row's `normalizeStatusWording` wording is mapped under: a booked flight's day becomes an ellipsis. */
export const jrtScanKey = (wording: string): string => jtMexicoKey(wording).replace(FLIGHT_DAY, '$1…$2…').replace(AWAITED_FLIGHT_DAY, '$1…$2…')
  .replace(CLEARED_FLIGHT_DAY, '$1…$2…').replace(TAKE_OFF_DAY, '$1…')
  .replace(FLIGHT_DATES, '$1…$2…').replace(DEPARTURE_DATE, '$1…').replace(SCHEDULED_DEPARTURE, '$1…').replace(LANDING_DATE, '$1… land').replace(BOOKED_FLIGHT, '…$1').replace(ESTIMATED_DAY, '$1…')
  .replace(PORT_FLIGHT_DAY, '货物到达口岸，预计…号航班起飞').replace(EXPECTED_FLIGHT_DAY, '$1…$2飞').replace(AIRLINE_FLIGHT_DAY, '$1…$2')
  .replace(SCHEDULED_FLIGHT, '$1…$2…').replace(LOADED_FLIGHT, '$1…月…日,$2…').replace(EXPECTED_FLIGHT, '$1…').replace(HANDED_TO_COURIER, '$1…').replace(NEW_ADDRESS, '$1…').replace(DELIVERY_WINDOW, '$1…').replace(SPANISH_FLIGHT, '$1…$2…').replace(FLIGHT_EN_ROUTE, '$1…')
  .replace(TRANSPORTED_TO, '$1…').replace(SENT_TO, '$1…').replace(ENTERED_EU, '已入欧盟，…').replace(BORDER_QUEUE, '拉脱维亚边境，排队待进入欧盟，…').replace(KAZAKH_TOWN, '$1…').replace(ROAD_REGION, (row, country: string) => (LISTED.has(row) ? row : `${country}…`)).replace(STATION_ARRIVAL, '$1…$2').replace(DELAYED_FLIGHT, '$1…$2…').replace(CANCELLED_FLIGHT, '$1…$2…$3')
  .replace(ETD_FLIGHT, '预计配载…航班（estimated flight departure time (etd:…)').replace(ETD_ENGLISH, '$1…$2').replace(RELEASED_HANDOVER_DAY, '已清关放行，预计…号交仓')
  .replace(GOFO_SUPPORT, '$1 …').replace(MISSING_MAIL_ID, '$1…');

// USPS's status followed by its sentence, which names the time, day and town: "Departed Shipping Partner Facility -> Your
// item departed a shipping partner facility at … in …". The status before the arrow takes its own entry, keyed as it is alone.
const USPS_SENTENCE = /^([^>]{1,80}?) -> your (?:item|package)\b/;
const uspsSentenceStage = (key: string): Stage | undefined => {
  const status = USPS_SENTENCE.exec(key)?.[1];
  return status ? WORDINGS.stage(jrtScanKey(status)) : undefined;
};

// The day an English half names becomes an ellipsis: "of the 27th", "on Nov 1.", "on Oct.24.", "(ETD:November 25)".
const HALF_DAY = /(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]{0,6}[ .?]{1,2})?\d{1,2}(?:st|nd|rd|th)?\.?(\)?)$/;
const halfKey = (half: string): string => normalizeStatusWording(half).replace(/,(?=\S)/g, ', ').replace(HALF_DAY, '…$1');

// The stage of each listed bilingual row, by its English half, so that the half the adapter shows maps as the whole row.
const HALVES = new Map<string, Stage | null>();
for (const entry of statuses.entries) {
  const half = englishHalf(entry.wording);
  if (half) HALVES.set(halfKey(half), entry.stage as Stage | null);
}

/**
 * The stage JRT's map gives a row, by its whole `normalizeStatusWording` wording:
 * JRT's own, the English the adapter shows for it, iMile's sentence relayed after iMile's step label on the
 * line into Italy ("Received, 【…】Your order has been received."), as iMile's own map reads it, or InPost's
 * after its status on the line into Poland.
 * A row's kind code, when it has one, groups many wordings and decides nothing.
 */
export function jrtStage(_code: string | null, wording: string): Stage | undefined {
  return listedStage(wording) ?? HALVES.get(halfKey(wording)) ?? halfStage(wording) ?? imileLabelledStage(wording) ?? inpostRelayedStage(wording) ?? undefined;
}

const listedStage = (wording: string): Stage | undefined => {
  const key = jrtScanKey(wording);
  return WORDINGS.stage(key) ?? uspsSentenceStage(key);
};

// A bilingual row the map does not list whole takes the stage of its English half when the map lists that:
// "航班已起飞（The flight has taken off）".
const halfStage = (wording: string): Stage | undefined => {
  const half = englishHalf(wording);
  return half ? listedStage(normalizeStatusWording(half)) : undefined;
};

/** What the row of the queue at the Latvian border tells beside it: the truck's number, the days it expects to wait and why. */
function borderQueueDetail(wording: string): string {
  const [, place, holidays, least, most] = BORDER_QUEUE.exec(wording) ?? [];
  const wait = least ? `a wait of ${most ? `${least} to ${most} days` : least === '1' ? '1 day' : `${least} days`} expected` : '';
  return [place ? `number ${place} in the queue` : '', [wait, holidays ? 'with the Christmas holidays abroad' : ''].filter(Boolean).join(' ')]
    .filter(Boolean).map((detail) => `, ${detail}`).join('');
}

/**
 * The English the adapter shows, by a row's `normalizeStatusWording` wording,
 * for a row JRT words only in Chinese, and for the airport row without the
 * flight it books, which is still to come; for a row in both languages, its
 * English half, as written (`shown`) when the caller has it.
 */
export const jrtEnglish = (_code: string | null, wording: string, shown: string = wording): string | undefined => {
  const english = WORDINGS.english(jrtScanKey(wording));
  return english === undefined ? englishHalf(shown) : `${english}${borderQueueDetail(wording)}`;
};

// FedEx's scans, which the tracker can list twice at one clock and place: in FedEx's Chinese and in its English.
const FEDEX_CHINESE: ReadonlyMap<string, string> = new Map(([
  ['货件信息已发送给 FedEx', 'Shipment information sent to FedEx'], ['已收取', 'Picked up'], ['途中', 'On the way'],
  ['已离开 FedEx 始发地服务站', 'Left FedEx origin facility'], ['到达FedEx集散中心', 'Arrived at FedEx hub'], ['离开FedEx集散中心', 'Departed FedEx hub'],
  ['国际货物放行 - 进口', 'International shipment release - Import'], ['抵达目的地分拣中心', 'At destination sort facility'],
  ['抵达当地 FedEx 服务站', 'At local FedEx facility'], ['已装上 FedEx 车辆等待递送', 'On FedEx vehicle for delivery'], ['已送达', 'Delivered'],
] as const).map(([chinese, english]) => [normalizeStatusWording(chinese), normalizeStatusWording(english)]));

/** Whether a row in FedEx's Chinese is the scan another row gives in FedEx's English, which stays. A row in Chinese alone is kept. */
export const repeatsJrtRow = (wording: string, other: string): boolean =>
  FEDEX_CHINESE.get(normalizeStatusWording(wording)) === normalizeStatusWording(other);

/** Whether a row is one UPS wrote, by its wording or its place in the United States: it is on UPS's wall clock. */
export const isJrtUpsRow = (wording: string, place: string): boolean => isHualeiUpsRow(wording) || /(?:^|,)\s*US$/.test(place.trim());

// DHL's English sentences, as the tracker copies them on the line into Europe: "The shipment has arrived at the parcel center.",
// the recipient's preferred location for its delivery, a round that found no one, or no such recipient, at the address,
// and the recipient's choice of another address.
const DHL_SENTENCE = /^the (?:international )?shipment\b|^the instruction data for this shipment\b|^a preferred location was designated as a reception option for this shipment\b|^the recipient (?:was not present|could not be found|has selected)\b/i;

// DHL's rows from Germany, before the parcel leaves for the destination country: the sender's data, the transport to
// DHL, the collection from the line, the parcel centre of origin, the export parcel centre, which its event texts call the
// destination's, and the transport abroad.
const DHL_GERMAN_ROW = /^(?:the instruction data|pick-up was successful)\b|\b(?:in transit to dhl|of origin|(?:processed in the destination|export) parcel center|transported to the destination country)\b/i;

// DHL's own event texts, in lower case, as the tracker copies them: "loaded to movement / tour vehicle", and
// its sentences shortened, as "shipment in transit to dhl".
const DHL_EVENT = /^(?:(?:un)?loaded (?:to|from) movement \/ tour vehicle|movement \/ tour vehicle arrived|pick-up was successful|sorted$|not delivered-(?:consignee|bad address)\b|held for consignee collection|shipment will be returned to origin\b|shipment in transit to dhl$)/i;

// Any other of DHL's texts beside a town or a country's code, the text and the place both in lower case, as "repacked" at
// "münchen", "in facility" at "it" or "not delivered" at "es": JRT writes none of its own rows so.
const LOWER_CASE = /^\p{Ll}[^\p{Lu}\p{Script=Han}]*$/u;

/**
 * Whether a row is one DHL wrote that the tracker copies, on DHL's wall clock where it scanned the parcel: its
 * sentences, to the minute and without a place, and its event texts and sentences with a town or a country's code.
 */
export const isJrtDhlRow = (wording: string, place = ''): boolean => DHL_SENTENCE.test(wording.trim()) || DHL_EVENT.test(wording.trim())
  || (LOWER_CASE.test(wording.trim()) && LOWER_CASE.test(place.trim()));

// DHL's label made for the parcel, "shipment information received" in lower case and without a place, comes on UTC's
// clock: DHL's own notice of the data follows from the next run after that instant, which on Germany's clock would have
// left runs out. JRT words its own row of the shipment's data with a capital.
const DHL_LABEL = /^shipment information received$/;
/** Whether a row is DHL's label, which the tracker copies on UTC's clock. */
export const isJrtDhlLabel = (wording: string, place: string): boolean => !place.trim() && DHL_LABEL.test(wording.trim());

// Royal Mail's pre-advice, which the tracker copies at Royal Mail's own digits on the line into the United Kingdom.
const ROYAL_MAIL_ADVICE = /^shipment announced$/i;
/** Whether a row is Royal Mail's pre-advice, on British time. */
export const isJrtRoyalMailAdvice = (wording: string, place: string): boolean => !place.trim() && ROYAL_MAIL_ADVICE.test(wording.trim());

/** Whether a DHL row is one from Germany, before the parcel leaves for the destination country. */
export const isJrtDhlGermanRow = (wording: string): boolean => DHL_GERMAN_ROW.test(wording);

/**
 * Whether a row, by its `normalizeStatusWording` wording, is one the map lists without a stage: a flight booked,
 * expected or delayed, before it flies, a new delivery date, or USPS's request to look for the parcel. No movement, so
 * it keeps the stage of the scan before it.
 */
export const isJrtFlightNotice = (wording: string): boolean => WORDINGS.unstaged(jrtScanKey(wording))
  || (WORDINGS.stage(jrtScanKey(wording)) === undefined && (HALVES.get(halfKey(wording)) === null || inpostRelayedStage(wording) === null));

const FLIGHT_NOTE = 'A flight booked, expected or delayed, before it flies, a new delivery date or a photo of the delivery: no movement, so the parcel keeps the stage of the scan before it.';

export const statusMap: CarrierStatusMap = { stage: jrtStage, gaps: [],
  gapNote: (_code, wording) => (!isJrtFlightNotice(wording) ? undefined
    : isUspsMissingMail(wording) ? MISSING_MAIL_NOTE : inpostRelayedStage(wording) === null ? INPOST_NOTICE : FLIGHT_NOTE) };

/** Whether a DHL row's place is a country's code alone, in either case ("it"): the destination's, on every row, in Germany too. */
export const isJrtDhlCountryCode = (wording: string, place: string): boolean =>
  /^[a-z]{2}$/i.test(place.trim()) && countryCode(place) !== null && isJrtDhlRow(wording, place);

// On the line into Canada that ends with Canada Post, the line writes a town after the country's code ("CA TORONTO"),
// and the tracker copies Canada Post's own scans before it ("TORONTO, CA").
const LINE_CANADA_TOWN = /^CA (\p{L}[^,]*)$/u;
const CANADA_POST_TOWN = /^\p{L}[^,]*, CA$/u;
/** The town of a place the line into Canada writes after the country's code; null for another place. */
export const jrtLineCanadaTown = (place: string): string | null => LINE_CANADA_TOWN.exec(place.trim())?.[1] ?? null;
/** Whether a place is a Canadian town as Canada Post's copied scans write it, where Canada Post has the parcel. */
export const isJrtCanadaPostTown = (place: string): boolean => CANADA_POST_TOWN.test(place.trim());
/** The line's Canadian town as Canada Post's copy of the same scan writes it; another place as it is. */
export const jrtCanadaPostPlace = (place: string): string => {
  const town = jrtLineCanadaTown(place);
  return town ? `${town}, CA` : place;
};
