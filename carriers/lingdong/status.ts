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
// The declaration for the crossing into Hong Kong names its batch ahead, by day and letter: "10.7B，申报过港中".
const BATCH = /^[0-9a-z][0-9a-z.\-/]{0,15}(，申报过港中)$/;
const withoutBatch = (wording: string): string => wording.replace(BATCH, '…$1');
// The English the map gives a row in Chinese alone: UPS's own for the rows the tracker copies from it.
const ENGLISH = new Map(statuses.entries.flatMap((entry) => ('english' in entry && entry.english
  ? [[normalizeStatusWording(entry.wording), entry.english] as const] : [])));

/** The English a row shows: the English half of a row in both languages, or the map's for a row in Chinese alone. */
export const lingdongShown = (wording: string): string | undefined => lingdongEnglish(wording) ?? ENGLISH.get(withoutBatch(normalizeStatusWording(wording)));

// The booked flight's day, as month.day and in English, "预计10.28航班/Flight scheduled for October 28th" or
// "预计11.9航班/Scheduled flight on November 9st", or as the day of the month in both, "预计30号航班【Expect flight 30th.】".
const FLIGHT_DAY = /^(预计)\d{1,2}\.\d{1,2}(航班\/(?:flight scheduled for|scheduled flight on) )[a-z]+ \d{1,2}(?:st|nd|rd|th)$/;
const FLIGHT_DATE = /^(预计)\d{1,2}(号航班【expect flight )\d{1,2}(?:st|nd|rd|th)(\.?】)$/;
// The same days in the English halves shown alone, the day sometimes right after the month's full stop: "Dec.11th".
const ENGLISH_FLIGHT_DAY = /^((?:flight scheduled for|scheduled flight on|expected flight on) )[a-z]+\.? ?\d{1,2}(?:st|nd|rd|th)$/;
const ENGLISH_FLIGHT_DATE = /^(expect flight )\d{1,2}(?:st|nd|rd|th)(\.?)$/;

// The line's own day of a flight, a month and the day of the month with a question mark between them as the tracker
// writes it: "Flight ETD Dec? 10.", "The flight has departed Dec? 10.".
const LINE_DAY = String.raw`[a-z]{3}\.?[?？]? ?\d{1,2}(?:st|nd|rd|th)?`;
// Its flight's estimated departure before it flies.
const FLIGHT_ETD = new RegExp(`^flight etd ${LINE_DAY}\\.?$`);

// The booked flight's day in Chinese alone, as month.day, month and day run together, or the day: "预计12.01号航班", "预计1201号航班", "预计13号的航班".
const CHINESE_FLIGHT_DAY = /^预计(?:\d{1,2}\.)?\d{1,4}号的?航班$/;

const FLIGHT_BOOKED = [FLIGHT_DAY, FLIGHT_DATE, ENGLISH_FLIGHT_DAY, ENGLISH_FLIGHT_DATE, FLIGHT_ETD, CHINESE_FLIGHT_DAY];
// The flight's expected landing once it has taken off, on the day of the month at the destination, after a delay to
// the flight's schedule when there is one: "There is a delay in the flight schedule. It is expected to arrive at the
// local time on the 21st", or the line's estimated arrival, "Flight ETA Dec? 10.".
// Or, in Chinese alone, the second leg's expected landing on a day of the month: "二程飞预计4号落地".
const ARRIVAL_FORECASTS = [/^(?:there is a delay in the flight schedule\. )?it is expected to arrive at the local time on the \d{1,2}(?:st|nd|rd|th)\.?$/,
  new RegExp(`^flight eta ${LINE_DAY}\\.?$`), /^二程飞预计\d{1,2}号落地$/];
// The flight's take-off on the line's day, a scan: "The flight has departed Dec? 10.".
const FLIGHT_DEPARTED = new RegExp(`^(the flight has departed )${LINE_DAY}\\.?$`);
// The second leg's take-off with the day it is due to land, as month and day run together or month.day: "二程已飞 预计1124号落地".
const SECOND_LEG_FLOWN = /^(二程已飞 预计)(?:\d{1,2}\.)?\d{1,4}(号落地)$/;
// The flight's arrival names the airport, "Arrived at <town> Airport".
const AIRPORT_ARRIVAL = /^(arrived at )[a-z][a-z .'-]{0,40}( airport)$/;
// A last mile's arrival at a town, in Chinese alone: "抵达<town>".
const TOWN_ARRIVAL = /^(抵达)\p{Script=Han}{2,12}$/u;
// The destination airport's code before the clearance agent's receipt: "<code>, Customs clearance agent received the
// shipment in destnation country.", misspelt as it comes.
const AGENT_AIRPORT = /^[a-z]{3}(, customs clearance agent received\b)/;

/** Whether a row, whole or by its English half, is the flight booked for the parcel before it flies: a forecast. */
export function isLingdongFlightBooked(wording: string): boolean {
  const english = lingdongEnglish(wording);
  return [wording, ...(english === undefined ? [] : [english])]
    .some((value) => FLIGHT_BOOKED.some((pattern) => pattern.test(normalizeStatusWording(value))));
}

/** Whether a row, whole or by its English half, is the booked flight's expected landing: a forecast. */
export function isLingdongArrivalForecast(wording: string): boolean {
  const english = lingdongEnglish(wording);
  return [wording, ...(english === undefined ? [] : [english])]
    .some((value) => ARRIVAL_FORECASTS.some((pattern) => pattern.test(normalizeStatusWording(value))));
}

// GOFO's delivery in France, with its note of the PIN and the door number and its contact line, which results leave out:
// "Delivered by Mailbox, PIN: No, Door NO: -. If you have any questions, please contact GOFO FR（…）".
const GOFO_DELIVERY = /^(delivered by [a-z][a-z ]{1,40}?)(?:, pin: [^,]{1,20}, door no: [^.]{1,40})?\. if you have any questions, please contact gofo\b.*$/;

// USPS's round with the hour or the window it expects to deliver in: "Out for Delivery, Expected Delivery by 9:00pm",
// "Out for Delivery, Expected Delivery Between 9:00am and 1:00pm".
const PROMISED_ROUND = /^(out for delivery, expected delivery )(?:by \d{1,2}:\d{2} ?[ap]m|between \d{1,2}:\d{2} ?[ap]m and \d{1,2}:\d{2} ?[ap]m)$/;

// A wording the map lists whole, such as UPS's arrival at a facility, before the town an arrival names, and the airport
// before the clearance agent's receipt, as an ellipsis.
function mapped(wording: string): Stage | undefined {
  return WORDINGS.get(wording) ?? WORDINGS.get(wording.replace(FLIGHT_DAY, '$1…$2…').replace(FLIGHT_DATE, '$1…$2…$3')
    .replace(ENGLISH_FLIGHT_DAY, '$1…').replace(ENGLISH_FLIGHT_DATE, '$1…$2').replace(AIRPORT_ARRIVAL, '$1…$2')
    .replace(TOWN_ARRIVAL, '$1…').replace(FLIGHT_DEPARTED, '$1…').replace(SECOND_LEG_FLOWN, '$1…$2').replace(AGENT_AIRPORT, '…$1').replace(BATCH, '…$1')
    .replace(GOFO_DELIVERY, '$1.').replace(PROMISED_ROUND, '$1…'));
}

// USPS's status followed by its sentence, which names the facility, the day and the time: "Arrived at USPS Facility -> Your
// item arrived at our USPS facility in … on … at …", "In Transit, Arriving On Time -> Your package is moving within the USPS
// network …", or USPS's label, "Shipping Label Created -> A shipping label has been prepared for your item …". The status
// before the arrow takes its own entry.
const USPS_SENTENCE = /^([^>]{1,80}?) -> (?:your (?:item|package)|a shipping label)\b/;
// UPS's category before its scan's description, as the tracker copies UPS's rows in English: "On the Way, Arrived at Facility".
const UPS_CATEGORY = /^(?:label created|we have your package|on the way|out for delivery|delivered), (.+)$/;
// A line's row in English with its Chinese in full-width brackets, followed after a full-width comma by a remark: the bag's
// number, the flight's planned times, a code. "Shipment Packing（货物装袋），袋号:…". The head before the comma takes its entry.
const LINE_REMARK = /^([a-z][a-z0-9 /'.-]{1,60}（[^（）a-z]{1,30}）)，\S.*$/u;
// The tracker's echo of a row after it, its Chinese or the same English again: "Arrived at USPS Facility(中文:Arrived at
// USPS Facility)". The row before the echo takes its entry.
const ECHOED = /^(.+?)\s*[(（]中文[:：][^()（）]*[)）]$/u;

/**
 * The stage Lingdong International's map gives a row, by its `normalizeStatusWording` wording or
 * the English half shown for it, with a booked flight's day, a departed flight's day and an arrival's airport or town read as ellipses. A row in both
 * languages that the map lacks whole is read by its English half, USPS's status with its sentence by the status,
 * UPS's scan after its category by the scan, a line's row with a remark after its brackets by the row before it, and a
 * row the tracker echoes after it by the row before the echo. A row's kind code, when it has one, groups many wordings
 * and decides nothing.
 */
export function lingdongStage(code: string | null, wording: string): Stage | undefined {
  const english = lingdongEnglish(wording);
  const status = USPS_SENTENCE.exec(wording)?.[1];
  const scan = UPS_CATEGORY.exec(wording)?.[1];
  const head = LINE_REMARK.exec(wording)?.[1];
  const echoed = ECHOED.exec(wording)?.[1];
  return mapped(wording) ?? (english === undefined ? undefined : mapped(english)) ?? (status === undefined ? undefined : mapped(status))
    ?? (scan === undefined ? undefined : mapped(scan)) ?? (head === undefined ? undefined : mapped(head))
    ?? (echoed === undefined ? undefined : lingdongStage(code, echoed));
}

// USPS's sentence for its move to the next facility, after the status it gives the parcel's schedule: "In Transit, Arriving On
// Time -> Your package is moving within the USPS network … it is currently in transit to the next facility."
const NEXT_FACILITY_SENTENCE = / -> your (?:item|package)\b.*\bcurrently in transit to the next facility\.?$/;

/**
 * The tracker can list a delivery partner's scan twice at one clock and place: its headline alone
 * and with the partner's sentence after a comma ("In transito" and "In transito, la spedizione è in
 * transito") or an arrow ("Departed USPS Facility" and "Departed USPS Facility -> Your item departed
 * …"), or after the partner's category ("Arrived at Facility" and "On the Way, Arrived at Facility").
 * USPS's "In Transit to Next Facility" comes with USPS's sentence after its status for the parcel's
 * schedule, which names the move. The line's own scan comes in Chinese alone beside the row in both languages
 * ("快件到达作业中心" and "Shipment arrived at facility(中文:快件到达作业中心)"). The headline alone is that scan again when both give one stage;
 * the fuller row stays. Two statuses alone are two rows.
 */
export function repeatsLingdongRow(wording: string, other: string): boolean {
  const [headline, fuller] = [normalizeStatusWording(wording), normalizeStatusWording(other)];
  const stage = lingdongStage(null, headline);
  return stage !== undefined && lingdongStage(null, fuller) === stage && (fuller.startsWith(`${headline}, `)
    || fuller.endsWith(`, ${headline}`) || fuller.endsWith(`(中文:${headline})`) || fuller.startsWith(`${headline} -> `)
    || headline === 'in transit to next facility' && NEXT_FACILITY_SENTENCE.test(fuller));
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
