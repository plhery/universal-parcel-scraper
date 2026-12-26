/**
 * The day a flight or a ship is expected, as forwarders' trackers announce it between their scans.
 *
 * Their staff type these rows, each in a layout of its own from one week to the next: "预计12.18日起飞", "预计12/18号航班",
 * "Flight ETD Dec? 18.", "Expected flight date is 12-18", "The flight is expected to depart on 12.18 and land on 12.19".
 * A carrier's map reads the layouts seen at it; `statusMapAnswer` asks here once that map is silent, so that a day in
 * another layout doesn't read as a movement. Only a row that says nothing else is one: "航班起飞，预计18号落地" tells that the
 * flight left, and "货物已交机场，预计18号的航班" that the airport has the goods (`stepBeforeForecast`).
 */

/** Why such a row has no stage. */
export const TRANSPORT_FORECAST = 'The day a flight or a ship is expected: a forecast, not a scan, so it keeps the stage of the scan before it.';

/** A day as forwarders' staff type it, by its month and day: "12.18", "12/18", "12-18", "12月18日", "2026-12-18". For the maps of rows that name one beside a step. */
export const TYPED_DAY = String.raw`(?:20\d{2}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?`;

const CLOCK = String.raw`\d{1,2}[:：]\d{2}(?::\d{2})?`;
// 12.18, 12/18, 12-18, 12月18, 2026-12-18, or the day of the month alone; an ellipsis where a map leaves the day out.
const DATE = String.raw`(?:20\d{2}[-/.年])?\d{1,2}[-/.月]\d{1,2}`;

const ZH_DAY = String.raw`(?:当地时间|美国时间|北京时间|当地)?\s?(?:${DATE}|\d{1,4}(?=\s?[号日])|…(?:月…)?)\s?[号日]?(?:\s?${CLOCK})?(?:凌晨|早上|上午|中午|下午|晚上)?(?:左右)?`;
const ZH_MOVE = '(?:起飞|飞出|飞|落地|降落|到港|抵港|靠港|离港|开船|开航|启航|抵达|到达)';
const ZH_SOURCE = '(?:(?:航司|船司|船公司)?(?:官网)?(?:最新)?(?:更新)?[:：]?)?';
const ZH_WHOSE = '(?:头程|首程|一程|二程|三程|大船|船|货机|飞机)?(?:航班|船期|飞)?';
const ZH_LATE = '(?:(?:延误|晚靠|晚开|推迟)[，,]?)?';
const ZH_EXPECTED = '(?:预计|預計|预定|计划|延误至|推迟至)(?:于|在|到)?(?:配载|安排|搭乘)?(?:航班|船期)?[:：]?';
// "预计12.18日起飞", "预计配载航班12月18日", "官网更新预计11/20开船，预计12/16到港，具体以实际到港为准".
// "预计航班落地时间(12.18)", "预计到港时间：12-18".
const ZH_TIME = String.raw`预计(?:航班)?${ZH_MOVE}时间\s?[:：]?\s?(?:\(${ZH_DAY}\)|（${ZH_DAY}）|${ZH_DAY})`;
const CHINESE = new RegExp(String.raw`^(?:${ZH_TIME}|${ZH_SOURCE}\s?${ZH_WHOSE}${ZH_LATE}\s?${ZH_EXPECTED}\s?${ZH_DAY}\s?的?(?:航班|船期)?${ZH_MOVE}?)`
  + String.raw`(?:[，,、\s]{0,2}(?:预计)?\s?${ZH_DAY}\s?${ZH_MOVE})?(?:[，,]\s?(?:具体|实际|以实际)[^，,。a-z]{0,24}为准)?[。~]?`
  // The same row again in English, in brackets, after a slash or right after the Chinese.
  + String.raw`(?:\s?[(（【/，,]?\s?(?<english>[a-z][^\p{Script=Han}]{5,160}))?$`, 'u');

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const ORDINAL = String.raw`\d{1,2}(?:st|nd|rd|th)?`;
const EN_DAY = String.raw`(?:the )?(?:${MONTH}[.?？]?\s?[?？]?\s?${ORDINAL}(?:,? 20\d{2})?|${ORDINAL}(?: of)?[ -]${MONTH}\.?(?:,?[ -]20\d{2})?|${DATE}|\d{1,2}(?:st|nd|rd|th)|…)(?:,?(?: at)? ${CLOCK})?`;
const EN_LEAVES = '(?:take off|depart|leave|fly|set sail|sail)';
const EN_LANDS = '(?:land|arrive)';
const EN_EXPECTED = '(?:estimated|expected|expect|scheduled|planned)';
const EN_WHOSE = '(?:the |your )?(?:(?:first|second|third|next|connecting) )?(?:flight|parcel|shipment|cargo|goods|vessel|ship)s?';
const EN_PLACE = String.raw`(?: (?:at|in|from) (?:the )?(?:(?:destination|departure|origin|local) ?)?(?:airport|seaport|port|country|time)| departure port)?`;
const EN_AT = ' (?:at|in) (?:the )?(?:(?:destination|departure|clearance|exit|origin) )?(?:port|airport|country)';
const ENGLISH = [
  // "Flight ETD Dec? 18.", "ETA: 2026-12-19 05:10".
  String.raw`(?:flight |vessel )?et[ad]\s?[:：]?\s?${EN_DAY}`,
  // "Estimated departure is December 18th", "Estimated time of arrival12/19 05:05", "Expected flight date is 12-18",
  // "Scheduled departure time of the flight: December 18th", "Estimated flight departure time (ETD:December 18)".
  String.raw`(?:flight )?${EN_EXPECTED} (?:flight )?(?:time of )?(?:departure|arrival|take-?off|landing|sailing|sail|flight)(?: (?:date|day|time))?(?: of the (?:flight|vessel|ship)|${EN_AT})?(?: is)?(?: on| for)?\s?[:：]?\s?(?:\(et[ad]\s?[:：]\s?)?${EN_DAY}\s?\)?`,
  // "Estimated 12-18 flights".
  String.raw`${EN_EXPECTED} ${EN_DAY} flights?`,
  // "Flight scheduled for December 18th", "Parcel scheduled for flight departure on 12-18", "Flight delayed, estimated departure on Dec 18."
  String.raw`(?:flight|parcel|vessel) (?:delayed[,.] )?${EN_EXPECTED} (?:for |on )?(?:(?:flight )?(?:departure|arrival):? )?(?:on |for )?${EN_DAY}`,
  // "The flight is expected to depart on 12.18 and land on 12.19", "Your parcel is expected to take off at 2026-12-18 09:15:00",
  // "Sorry, the second flight has been delayed and is expected to land on 12.19".
  String.raw`(?:sorry, )?${EN_WHOSE} (?:(?:has been|will be|is) delayed and )?(?:is|are) (?:now )?${EN_EXPECTED} to (?:${EN_LEAVES}|${EN_LANDS})${EN_PLACE} (?:(?:on|at|by) )?${EN_DAY}(?: and (?:to )?${EN_LANDS}${EN_PLACE} (?:on|at|by) ${EN_DAY})?`,
].map((row) => new RegExp(String.raw`^(?:${row})(?: local time)?\s?[.。]?$`, 'u'));

// Words of something that has happened, which a row's English half can add: "The flight has departed, expected to land at 18".
const HAPPENED = /\b(?:has|have) (?!been (?:delayed|scheduled|expected|rescheduled)\b)|\b(?:departed|arrived|landed|taken off|took off|loaded|released|cleared|delivered to|handed)\b/;

/** Whether a row, by its `normalizeStatusWording` wording, is nothing but the day a flight or a ship is expected. */
export function transportForecast(wording: string): boolean {
  const chinese = CHINESE.exec(wording);
  if (chinese) return !HAPPENED.test(chinese.groups?.english ?? '');
  return ENGLISH.some((row) => row.test(wording));
}

/** The step a row tells before the day it expects a flight or a ship: "航班起飞" of "航班起飞，预计18号落地". Undefined for another row. */
export function stepBeforeForecast(wording: string): string | undefined {
  const [, step, forecast] = /^([^，,；;]{2,40})[，,；;]\s?(\S.*)$/u.exec(wording) ?? [];
  return step && forecast && !transportForecast(wording) && transportForecast(forecast) ? step : undefined;
}
