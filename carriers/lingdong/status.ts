import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// A row in Chinese and then the same in English, after a slash or in 【】: "航班抵达【Flight arrival】".
const BILINGUAL = /^([^a-z【】/]*\p{Script=Han}[^a-z【】/]*)(?:\/([^\p{Script=Han}【】/]*[a-z][^\p{Script=Han}【】/]*)|【([^\p{Script=Han}【】]*[a-z][^\p{Script=Han}【】]*)】)$/iu;

/** The English half of a row Lingdong International words in Chinese and then in English, which the adapter shows. */
export function lingdongEnglish(wording: string): string | undefined {
  const match = BILINGUAL.exec(wording.trim());
  return match ? (match[2] ?? match[3])!.trim() : undefined;
}

// Each wording, and the English half of a row in both languages, which the map reads as the whole row.
const WORDINGS = new Map<string, Stage>(statuses.entries.filter((entry) => entry.stage).flatMap((entry) => {
  const english = lingdongEnglish(entry.wording);
  return [entry.wording, ...(english ? [english] : [])].map((wording) => [normalizeStatusWording(wording), entry.stage as Stage] as const);
}));
// The English the map gives a row the tracker copies from UPS in Chinese alone: UPS's own.
const ENGLISH = new Map(statuses.entries.flatMap((entry) => ('english' in entry && entry.english
  ? [[normalizeStatusWording(entry.wording), entry.english] as const] : [])));

/** The English a row shows: the English half of a row in both languages, or UPS's English for UPS's row in Chinese alone. */
export const lingdongShown = (wording: string): string | undefined => lingdongEnglish(wording) ?? ENGLISH.get(normalizeStatusWording(wording));

// The booked flight's day, as month.day and in English, "预计10.28航班/Flight scheduled for October 28th" or
// "预计11.9航班/Scheduled flight on November 9st", or as the day of the month in both, "预计30号航班【Expect flight 30th.】".
const FLIGHT_DAY = /^(预计)\d{1,2}\.\d{1,2}(航班\/(?:flight scheduled for|scheduled flight on) )[a-z]+ \d{1,2}(?:st|nd|rd|th)$/;
const FLIGHT_DATE = /^(预计)\d{1,2}(号航班【expect flight )\d{1,2}(?:st|nd|rd|th)(\.?】)$/;
// The same days in the English halves shown alone.
const ENGLISH_FLIGHT_DAY = /^((?:flight scheduled for|scheduled flight on|expected flight on) )[a-z]+\.? \d{1,2}(?:st|nd|rd|th)$/;
const ENGLISH_FLIGHT_DATE = /^(expect flight )\d{1,2}(?:st|nd|rd|th)(\.?)$/;

const FLIGHT_BOOKED = [FLIGHT_DAY, FLIGHT_DATE, ENGLISH_FLIGHT_DAY, ENGLISH_FLIGHT_DATE];
// The flight's expected landing once it has taken off, on the day of the month at the destination, after a delay to
// the flight's schedule when there is one: "There is a delay in the flight schedule. It is expected to arrive at the
// local time on the 21st".
const ARRIVAL_FORECAST = /^(?:there is a delay in the flight schedule\. )?it is expected to arrive at the local time on the \d{1,2}(?:st|nd|rd|th)\.?$/;
// The flight's arrival names the airport, "Arrived at <town> Airport".
const AIRPORT_ARRIVAL = /^(arrived at )[a-z][a-z .'-]{0,40}( airport)$/;
// A last mile's arrival at a town, in Chinese alone: "抵达<town>".
const TOWN_ARRIVAL = /^(抵达)\p{Script=Han}{2,12}$/u;

/** Whether a row, whole or by its English half, is the flight booked for the parcel before it flies: a forecast. */
export function isLingdongFlightBooked(wording: string): boolean {
  const english = lingdongEnglish(wording);
  return [wording, ...(english === undefined ? [] : [english])]
    .some((value) => FLIGHT_BOOKED.some((pattern) => pattern.test(normalizeStatusWording(value))));
}

/** Whether a row, whole or by its English half, is the booked flight's expected landing: a forecast. */
export function isLingdongArrivalForecast(wording: string): boolean {
  const english = lingdongEnglish(wording);
  return [wording, ...(english === undefined ? [] : [english])].some((value) => ARRIVAL_FORECAST.test(normalizeStatusWording(value)));
}

// A wording the map lists whole, such as UPS's arrival at a facility, before the town an arrival names as an ellipsis.
function mapped(wording: string): Stage | undefined {
  return WORDINGS.get(wording) ?? WORDINGS.get(wording.replace(FLIGHT_DAY, '$1…$2…').replace(FLIGHT_DATE, '$1…$2…$3')
    .replace(ENGLISH_FLIGHT_DAY, '$1…').replace(ENGLISH_FLIGHT_DATE, '$1…$2').replace(AIRPORT_ARRIVAL, '$1…$2')
    .replace(TOWN_ARRIVAL, '$1…'));
}

// USPS's status followed by its sentence, which names the facility, the day and the time: "Arrived at USPS Facility -> Your
// item arrived at our USPS facility in … on … at …". The status before the arrow takes its own entry.
const USPS_SENTENCE = /^([^>]{1,80}?) -> your item\b/;
// UPS's category before its scan's description, as the tracker copies UPS's rows in English: "On the Way, Arrived at Facility".
const UPS_CATEGORY = /^(?:label created|we have your package|on the way|out for delivery|delivered), (.+)$/;

/**
 * The stage Lingdong International's map gives a row, by its `normalizeStatusWording` wording or
 * the English half shown for it, with a booked flight's day and an arrival's airport or town read as ellipses. A row in both
 * languages that the map lacks whole is read by its English half, USPS's status with its sentence by the status, and
 * UPS's scan after its category by the scan.
 * A row's kind code, when it has one, groups many wordings and decides nothing.
 */
export function lingdongStage(_code: string | null, wording: string): Stage | undefined {
  const english = lingdongEnglish(wording);
  const status = USPS_SENTENCE.exec(wording)?.[1];
  const scan = UPS_CATEGORY.exec(wording)?.[1];
  return mapped(wording) ?? (english === undefined ? undefined : mapped(english)) ?? (status === undefined ? undefined : mapped(status))
    ?? (scan === undefined ? undefined : mapped(scan));
}

const FLIGHT_BOOKED_NOTE = 'The flight booked for the parcel, before it flies: a forecast, so the parcel keeps the stage of the scan before it.';
const ARRIVAL_FORECAST_NOTE = "The flight's expected landing, delayed or not: a forecast, so the parcel keeps the stage of the scan before it.";

/**
 * The booked flight and its expected landing, whole or by the English half shown, have no stage of their own: they keep the one
 * before them.
 */
export const statusMap: CarrierStatusMap = { stage: lingdongStage, gaps: [],
  gapNote: (_code, wording) => (isLingdongFlightBooked(wording) ? FLIGHT_BOOKED_NOTE
    : isLingdongArrivalForecast(wording) ? ARRIVAL_FORECAST_NOTE : undefined) };
