import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { TYPED_DAY } from '../../core/status/forecast.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// Its notes on the booked flight name the day by month and ordinal: "Estimated departure is November 22nd", or on
// another line "Expected flight on Nov. 26th", or by month and day in figures: "Expected flight date is 11-26.". The
// day becomes an ellipsis.
const ESTIMATED_DAY = /^(estimated (?:departure|arrival date) is |expected flight on )[a-z]+\.? \d{1,2}(?:st|nd|rd|th)$/;
const FLIGHT_DATE = /^(expected flight date is )\d{1,2}-\d{1,2}\.?$/;
// The airport's receipt names the day its flight leaves, in both halves: "快件抵达机场，预计16号航班飞（The parcel has arrived at the
// airport and is currently being loaded onto a flight; it is scheduled to depart on 16 ）". The day becomes an ellipsis.
const AT_AIRPORT = new RegExp(String.raw`^(快件抵达机场，预计)(?:${TYPED_DAY}|\d{1,2})(号航班飞（the parcel has arrived at the airport and is currently being loaded onto a flight; it is scheduled to depart on )(?:${TYPED_DAY}|\d{1,2})( ?）)$`);
// The flight's landing names the airport: "Arrived at Sample Airport". The name becomes an ellipsis.
const AIRPORT = /^(arrived at )[a-z][a-z .'-]{0,40}( airport)$/;
// USPS's rows on the American last mile can add its sentence naming the facility, the day and the time after an arrow:
// "Departed USPS Facility -> Your item departed our USPS facility in …". The sentence becomes an ellipsis.
const USPS_SENTENCE = /^([a-z][a-z ]{2,60} usps facility -> )your item .+$/;

// Its notes in Chinese name the booked flight's day by month and day, in whatever layout its staff type it: "预计12.18日起飞".
// The day becomes an ellipsis.
const FLIGHT_DAY_ZH = new RegExp(String.raw`^(预计)(?:${TYPED_DAY}|\d{1,2}日)号?(起飞)$`, 'u');
// The flight the parcel is loaded for, with the day of the month it is expected to leave on: "已配载航班预计16号起飞".
const LOADED_FLIGHT = new RegExp(String.raw`^(已配载航班预计)(?:${TYPED_DAY}|\d{1,2})号?(起飞)$`, 'u');
// China Post's labels on its leg name a place or an office in 【】: "邮件到达处理中心【东莞市】". The name becomes an ellipsis.
const BRACKETED = /【[^【】]+】/g;
// The tracker's echo of a row after it, the same Chinese again: "包裹已经起飞(中文:包裹已经起飞)". The row before it counts.
const ECHOED = /^(.+?)\s*[(（]中文[:：][^()（）]*[)）]$/u;

// GOFO's delivery in the United States with where it left the parcel and its support number, which the line cuts short and a reader is not shown.
const GOFO_DELIVERED = /^delivered, (?!to original sender\b)[^.]{1,60}\.(?: for delivery issues (?:&|and) tracking support, contact gofo\b.*)?$/;

// The air agent's take-off names its day by month and day: "The flight has departed Jan 5.". The day becomes an ellipsis, and so does
// the destination airport's code its clearance agent's receipt opens with: "AMS, Customs clearance agent received the shipment …".
const DEPARTED_DAY = /^(the flight has departed) [a-z]{3,9}[.?？]? ?\d{1,2}\.?$/;
const AGENT_AIRPORT = /^[a-z]{3}(, customs clearance agent received the shipment in desti?nation country\.?)$/;

// The English row of 快件到达作业中心, at the same second: an operations centre taking in a parcel the line already has. Other
// lines write the same words for their first receipt and share a text for it, which an entry in statuses.json would take away.
const AT_CENTRE = 'package received and scanned at warehouse';

const key = (wording: string): string => wording.replace(ECHOED, '$1').replace(GOFO_DELIVERED, 'delivered, …. for delivery issues & tracking support, contact gofo at …').replace(ESTIMATED_DAY, '$1…').replace(FLIGHT_DATE, '$1…')
  .replace(FLIGHT_DAY_ZH, '$1…日$2').replace(LOADED_FLIGHT, '$1…号$2').replace(AIRPORT, '$1…$2').replace(AT_AIRPORT, '$1…$2…$3').replace(USPS_SENTENCE, '$1…').replace(BRACKETED, '【…】')
  .replace(DEPARTED_DAY, '$1 …').replace(AGENT_AIRPORT, '…$1');

/** The stage Qilin's map gives a row, by its `normalizeStatusWording` wording. A row's kind code decides nothing. */
export function qlgjStage(_code: string | null, wording: string): Stage | undefined {
  const row = key(wording);
  return row === AT_CENTRE ? 'in_transit' : WORDINGS.stage(row);
}

/** The English the adapter shows for a row the line words only in Chinese. */
export function qlgjEnglish(_code: string | null, wording: string): string | undefined {
  return WORDINGS.english(wording.replace(ECHOED, '$1'));
}

/**
 * Whether a row, by its `normalizeStatusWording` wording, is one the map lists without a stage: the booked flight's
 * departure or arrival day, before it flies, or a row naming only the country. Neither is a movement, so it keeps the
 * stage of the scan before it.
 */
export const isQlgjNotice = (wording: string): boolean => WORDINGS.unstaged(key(wording));

const NOTES = new Map(statuses.entries.flatMap(entry => entry.stage === null && entry.note
  ? [[normalizeStatusWording(entry.wording), entry.note] as const] : []));

export const statusMap: CarrierStatusMap = { stage: qlgjStage, gaps: [], gapNote: (_code, wording) => NOTES.get(key(wording)) };

// DHL's sentences and event texts the tracker copies on the line into Europe, on DHL's wall clock where it scanned the
// parcel, most without a place, and those from Germany before the parcel leaves for the destination country: its
// collection from the line, and its export centre, which they call the destination's.
const DHL_SENTENCE = /^(?:the (?:international )?shipment\b|the instruction data for this shipment\b|pick-up was successful\b|(?:un)?loaded (?:to|from) movement \/ tour vehicle\b|movement \/ tour vehicle arrived\b)/i;
const DHL_GERMAN_ROW = /^(?:the instruction data|pick-up was successful)\b|\b(?:of origin|(?:processed in the destination|export) parcel center|transported to the destination country)\b/i;

/** Whether a row is one the tracker copies from DHL, on DHL's wall clock. */
export const isQlgjDhlRow = (wording: string): boolean => DHL_SENTENCE.test(wording.trim());
/** Whether a DHL row is one from Germany, before the parcel leaves for the destination country. */
export const isQlgjDhlGermanRow = (wording: string): boolean => DHL_GERMAN_ROW.test(wording);
