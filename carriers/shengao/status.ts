import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { chinaPostDestinationStage, chinaPostRelayedStage } from '../china-post/status.js';
import { imileLabelledStage } from '../imile/status.js';
import statuses from './statuses.json' with { type: 'json' };

export const ENTRIES: readonly { readonly code?: string; readonly wording: string; readonly english?: string; readonly stage: string | null }[] = statuses.entries;
const WORDINGS = statusWordings(ENTRIES);

// The rows about the flight name its days, which the map reads as an ellipsis: the booked take-off ("航空排航，预计8号起飞:
// Flight scheduled, expected to take off on the 8th"), the connection on the way ("航班二程中转，预计当地时间9号到达目的地：
// The flight has a stopover … on the 9th local time.") and the estimates in English ("Estimated departure is January 8th",
// "Expected flight date is 1-8.", its month and day).
const BOOKED_TAKE_OFF = /^航空排航[，,] ?预计\d{1,2}号起飞[:：] ?flight scheduled, expected to take off on the \d{1,2}(?:st|nd|rd|th)$/;
const STOPOVER = /^航班二程中转[，,] ?预计当地时间\d{1,2}号到达目的地[:：] ?the flight has a stopover on the second leg and is expected to arrive at the destination on the \d{1,2}(?:st|nd|rd|th) local time\.?$/;
const ESTIMATED_DAY = /^(estimated (?:departure|arrival date) is )[a-z]+ \d{1,2}(?:st|nd|rd|th)$/;
const EXPECTED_FLIGHT = /^(expected flight date is )\d{1,2}-\d{1,2}\.?$/;
// The booked flight's day in both halves: "预计2号航班【Expect flight 2th.】".
const FLIGHT_DAY = /^(预计)\d{1,2}(号航班【expect flight )\d{1,2}(?:st|nd|rd|th)(\.】)$/;
// The airport a line's arrival names: "Arrived at XX Example International Airport".
const AIRPORT = /^(arrived at )[^,;:…]{1,80}( airport)$/;
// The take-off a line's short rows date by month and day, the month's abbreviation sometimes followed by a question mark:
// "The flight has departed Mar? 8.". The rows' own clock is when the line wrote them.
const DEPARTED_ON = /^(the flight has departed )[a-z]{3}\?? ?\d{1,2}\.?$/;
// The estimated take-off and landing they date the same way: "Flight ETD Mar? 8.", "Flight ETA Mar? 9.".
const FLIGHT_ESTIMATE = /^(flight et[ad] )[a-z]{3}\?? ?\d{1,2}\.?$/;
// The arrival at the airport with the day its flight leaves: "快件抵达机场，预计5号航班飞（The parcel has arrived at the airport and
// is currently being loaded onto a flight; it is scheduled to depart on 5 ）".
const AT_AIRPORT = /^(快件抵达机场，预计)\d{1,2}(号航班飞（the parcel has arrived at the airport and is currently being loaded onto a flight; it is scheduled to depart on )\d{1,2}( ?）)$/;
// The flights it estimates by month and day: "Estimated 12-3 flights".
const ESTIMATED_FLIGHTS = /^(estimated )\d{1,2}-\d{1,2}( flights?)$/;
// A partner's sort facility in China, named after its scan: "Arrived at Sort Facility SHENZHEN", "Departed Facility in SHENZHEN".
const FACILITY = /^(arrived at sort facility |departed facility in )[^,;:…]{1,60}$/;
// The flight the parcel is loaded for, with the day it is expected to leave on: "已配载航班预计16号起飞".
const LOADED_FLIGHT = /^(已配载航班预计)\d{1,2}(号起飞)$/;
// The take-off it expects, by month and day: "预计11.8日起飞".
const EXPECTED_TAKE_OFF = /^(预计)\d{1,2}\.\d{1,2}(日起飞)$/;
// The line's warehouse in the United States, by its state and city: "Your item arrived at US XX Example warehouse".
const US_WAREHOUSE = /^(your item arrived at us )[a-z]{2} [^,;:…]{1,80}( warehouse)$/;
// GOFO's delivery with where it left the parcel and its support number, which the line cuts short and repeats after 中文; a reader is shown it without them.
const GOFO_DELIVERED = /^delivered, (?!to original sender\b)[^.]{1,60}\.(?: for delivery issues (?:&|and) tracking support, contact gofo\b.*)?$/;
// The clearance agent's receipt after the destination airport's code: "XXX, Customs clearance agent received the shipment …".
const AGENT_AIRPORT = /^[a-z]{3}(, customs clearance agent received the shipment in desti?nation country\.)$/;

// A line's record of the parcel's data, dated in its words: "于 2026-03-03 10:00:00 收到电子信息。".
const DATA_RECEIVED = /^(于 )\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?( 收到电子信息。)$/;

// A partner's echo of a row after it, in Chinese or the same words again: "包裹已经起飞(中文:包裹已经起飞)". The row before it counts.
const ECHOED = /^(.+?)\s*[(（]中文[:：][^()（）]*[)）]$/u;

// A partner's row with its place and the same words again after it: "Handover to airline,CN,Handover to airline".
const REPEATED = /^(.+?)\s*,[^,]{2,30},\1$/u;

// The country's code a line writes before its landing: "US,Shipment has arrived in the destination region …".
const LANDED_IN = /^[a-z]{2},(?=shipment has arrived in the destination region\b)/;

/** The key a row's `normalizeStatusWording` wording is mapped under, without its echo: a day the flight's rows name, or an airport or its code, becomes an ellipsis. */
const scanKey = (wording: string): string => wording
  .replace(ECHOED, '$1')
  .replace(REPEATED, '$1')
  .replace(LANDED_IN, '')
  .replace(BOOKED_TAKE_OFF, '航空排航，预计…号起飞: flight scheduled, expected to take off on the …')
  .replace(STOPOVER, '航班二程中转，预计当地时间…号到达目的地：the flight has a stopover on the second leg and is expected to arrive at the destination on the … local time.')
  .replace(ESTIMATED_DAY, '$1…')
  .replace(EXPECTED_FLIGHT, '$1…')
  .replace(FLIGHT_DAY, '$1…$2…$3')
  .replace(AIRPORT, '$1…$2')
  .replace(DEPARTED_ON, '$1…')
  .replace(FLIGHT_ESTIMATE, '$1…')
  .replace(AT_AIRPORT, '$1…$2…$3')
  .replace(ESTIMATED_FLIGHTS, '$1…$2')
  .replace(FACILITY, '$1…')
  .replace(LOADED_FLIGHT, '$1…$2')
  .replace(EXPECTED_TAKE_OFF, '$1…$2')
  .replace(US_WAREHOUSE, '$1…$2')
  .replace(GOFO_DELIVERED, 'delivered, …. for delivery issues & tracking support, contact gofo at …')
  .replace(AGENT_AIRPORT, '…$1')
  .replace(DATA_RECEIVED, '$1…$2');

/**
 * The stage SHENGAO's map gives a row, by its `normalizeStatusWording` wording: the carrier's own,
 * or the English the adapter shows for it, then iMile's sentence after iMile's step label, as the
 * tracker copies the last-mile partner's scans in Italy ("In Transit, Your order has arrived at 【…】"),
 * then China Post's scans in Chinese, as China Post's map reads them, on the line that sends the parcel
 * by EMS: its offices in 【】 ("邮件到达【…】"), the exchange office's dispatch, customs at both ends and the
 * destination post's scans ("离开【…】处理中心", "到达境外自提点"). A row's kind code decides nothing.
 */
export function shengaoStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(scanKey(wording)) ?? imileLabelledStage(wording) ?? chinaPostRelayedStage(wording)
    ?? chinaPostDestinationStage(wording);
}

/** The English the adapter shows for a row the platform words only in Chinese, by its `normalizeStatusWording` wording. */
export const shengaoEnglish = (_code: string | null, wording: string): string | undefined => WORDINGS.english(scanKey(wording));

// A row without words, which the tracker shows by its place alone, a country's two-letter code ("CN"), at the minute
// of the line's scan beside it.
const PLACE_ONLY = /^[a-z]{2}$/;

/**
 * Whether a row, by its `normalizeStatusWording` wording, is one the map lists without a stage: the flight booked or
 * estimated before it flies, a forecast, not a movement, and the British last mile's record of the parcel's data; or a
 * row without words shown by its place alone. Each keeps the stage of the scan before it.
 */
export const isShengaoNotice = (wording: string): boolean => PLACE_ONLY.test(wording) || WORDINGS.unstaged(scanKey(wording));

const FORECAST_NOTE = 'A flight booked or estimated before it flies: a forecast, so the parcel keeps the stage of the scan before it.';
const DATA_NOTE = 'The last mile\'s record of the parcel\'s data, which moves nothing: the parcel keeps the stage of the scan before it.';
const PLACE_ONLY_NOTE = 'A row without words, shown by its place alone, a country\'s code: the parcel keeps the stage it had.';

export const statusMap: CarrierStatusMap = {
  stage: shengaoStage,
  gaps: [],
  gapNote: (_code, wording) => (PLACE_ONLY.test(wording) ? PLACE_ONLY_NOTE : wording === 'shipment data processed' ? DATA_NOTE : isShengaoNotice(wording) ? FORECAST_NOTE
    : imileLabelledStage(wording) === null ? 'A line iMile relays that moves nothing, such as a stock count: the parcel keeps the stage it had.' : undefined),
};
