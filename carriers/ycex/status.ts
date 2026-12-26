import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { TRANSPORT_FORECAST, TYPED_DAY } from '../../core/status/forecast.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

export const ENTRIES: readonly { readonly code?: string; readonly wording: string; readonly stage: string | null }[] = statuses.entries;
const WORDINGS = statusWordings(statuses.entries);

// The flight rows name a day of the month, "预计5号的航班", "预计7号落地", or a month and a day, "预计12.7号落地", and the
// English the adapter shows for them the ordinal, "the flight of the 5th", "land on the 7th", or the day as it is typed.
const DAY = new RegExp(String.raw`(预计)(\d{1,2}(?=号)|${TYPED_DAY})号?`);
const SHOWN_DAY = new RegExp(String.raw` (?:the \d{1,2}(?:st|nd|rd|th)|${TYPED_DAY})$`);

/** The wording a row is listed under: the day a flight row names stands as "…". */
export const ycexKey = (wording: string): string => wording.replace(DAY, '$1…号').replace(SHOWN_DAY, ' the …');

const ordinal = (day: number): string => {
  const teen = day % 100 >= 11 && day % 100 <= 13;
  return `${day}${teen ? 'th' : ['th', 'st', 'nd', 'rd'][day % 10] ?? 'th'}`;
};

/** The stage YCEX's map gives a row, by its `normalizeStatusWording` wording. A row's kind code decides nothing. */
export function ycexStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(ycexKey(wording));
}

/** The English the adapter shows for a row the platform words only in Chinese, a flight row with its day. */
export function ycexEnglish(_code: string | null, wording: string): string | undefined {
  const english = WORDINGS.english(ycexKey(wording));
  const day = DAY.exec(wording)?.[2];
  return english && day ? english.replace('the …', /^\d+$/.test(day) ? `the ${ordinal(Number(day))}` : day) : english;
}

export const statusMap: CarrierStatusMap = { stage: ycexStage, gaps: [],
  gapNote: (_code, wording) => (WORDINGS.unstaged(ycexKey(wording)) ? TRANSPORT_FORECAST : undefined) };
