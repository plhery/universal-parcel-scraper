import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// The flight the parcel is loaded for names its day in both halves: "预计配载航班12月3日,Expected flight on December 3th".
const LOADED_FLIGHT = /^(预计配载航班)\d{1,2}月\d{1,2}日[,，] ?(expected flight on )[a-z]{3,9}\.? ?\d{1,2}(?:st|nd|rd|th)?$/;

/** The wording a row is listed under: a flight's day stands as "…". */
const key = (wording: string): string => wording.replace(LOADED_FLIGHT, '$1…月…日,$2…');

/**
 * The stage Xinshi Tongda International's map gives a row, by its `normalizeStatusWording` wording: the platform's own
 * rows, as its other tenants write them, or the English the adapter shows for them. A row's kind code decides nothing.
 */
export function xinshiTongdaStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(key(wording));
}

/** The English the adapter shows for a row the platform words only in Chinese, by its `normalizeStatusWording` wording. */
export const xinshiTongdaEnglish = (_code: string | null, wording: string): string | undefined => WORDINGS.english(key(wording));

/**
 * Whether a row, by its `normalizeStatusWording` wording, is one the map lists without a stage: a label printed, the
 * destination post told of the parcel or a flight booked, which moves nothing, so the parcel keeps the stage of the scan before it.
 */
export const isXinshiTongdaNotice = (_code: string | null, wording: string): boolean => WORDINGS.unstaged(key(wording));

// Why each wording listed without a stage has none.
const NOTES = new Map(statuses.entries.filter((entry) => entry.stage === null)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.note] as const));

export const statusMap: CarrierStatusMap = { stage: xinshiTongdaStage, gaps: [], gapNote: (_code, wording) => NOTES.get(key(wording)) };
