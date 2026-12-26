import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { TYPED_DAY } from '../../core/status/forecast.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { chinaPostDestinationStage, chinaPostEnglish, chinaPostRelayedStage } from '../china-post/status.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);
// A row relayed from the delivery carrier can end with its tracking link in brackets.
const LINK = /\s*\([^()]*https?:\/\/[^()]*\)$/;
// Mayi Yinfu's flight rows lead with the step, then a comma, the day it expects and a translation.
const STEP = /^(\p{Script=Han}+)[，,]/u;
/** The flight booked for the parcel, a row of the scripted track: still to come. */
export const FLIGHT_BOOKED = /^已排航班$/u;
// The day a flight row expects the next flight or landing: "，预计6号的航班", "，二程预计8号的航班", "，预计12/8号落地".
const EXPECTED_DAY = new RegExp(String.raw`^(\p{Script=Han}+)[，,]\p{Script=Han}*预计(?:\d{1,2}号|${TYPED_DAY})`, 'u');

// Rows that end with their English after a semicolon, read by that English where the Chinese varies:
// the release once customs cleared the parcel and the parcel's entry into the warehouse before its
// flight, both in transit, and the flight the forwarder expects to load it on, still to come. The
// warehouse entry's own date has passed when the row comes; the plan it adds is the flight's day.
const IN_TRANSIT = /[；;]\s*(?:after customs clearance$|warehouse entry time:)/;
const FORECASTS: readonly (readonly [RegExp, string])[] = [
  [/[；;]\s*estimated [a-z]+ flight time:/, 'The flight time the forwarder expects, still to come: no scan, so the parcel keeps the stage of the scan before it.'],
];

/**
 * The stage Mayi Yinfu's map gives a row, by its `normalizeStatusWording`
 * wording, else by that wording without the partner's link, else by the step
 * it leads with, else by the English it ends with, else as China Post's map
 * reads the China Post scans it relays in Chinese when the parcel goes by post
 * ("邮件离开【…】", "【…】已出口直封"). A row's kind code groups many wordings
 * and decides nothing. A row that only names the day a flight is expected
 * ("Estimated departure is December 3th") has no stage.
 */
export function mayiyinfuStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(wording) ?? WORDINGS.stage(wording.replace(LINK, '')) ?? WORDINGS.stage(STEP.exec(wording)?.[1] ?? '')
    ?? (IN_TRANSIT.test(wording) ? 'in_transit' : undefined) ?? chinaPostRelayedStage(wording);
}

/**
 * The English a row shows, by its `normalizeStatusWording` wording: a flight
 * row's step's, without the day it expects, which is still to come, or, for
 * one of China Post's scans relayed in Chinese that Mayi Yinfu's map does not
 * read itself, the English China Post's adapter shows, which leaves out the
 * office an arrival or a departure names: the row's place names it.
 */
export function mayiyinfuEnglish(_code: string | null, wording: string): string | undefined {
  const step = EXPECTED_DAY.exec(wording)?.[1];
  if (step) return WORDINGS.english(step);
  return /\p{Script=Han}/u.test(wording) && WORDINGS.stage(wording) === undefined
    && (chinaPostRelayedStage(wording) || chinaPostDestinationStage(wording)) ? chinaPostEnglish(wording) : undefined;
}

export const statusMap: CarrierStatusMap = {
  stage: mayiyinfuStage,
  gaps: [],
  gapNote: (_code, wording) => FORECASTS.find(([pattern]) => pattern.test(wording))?.[1],
};
