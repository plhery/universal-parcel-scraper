import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { withoutGofoSupportLine } from '../gofo/support.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// The note on the flight booked for the parcel names its month and day: "预计1.15航班". The date becomes an ellipsis.
const FLIGHT_DATE = /^(预计)\d{1,2}\.\d{1,2}(航班)$/;

/**
 * The wording a row is listed under: a flight's date stands as "…", and a scan relayed from GOFO in the United States
 * drops the support line GOFO appends to its delivery, which names its phone and email.
 */
const key = (wording: string): string => withoutGofoSupportLine(wording.replace(FLIGHT_DATE, '$1…$2'));

/**
 * The stage Wochi International's map gives a row, by its `normalizeStatusWording` wording. A row's kind code decides
 * nothing; wordings the map does not list are left to the shared wording rules.
 */
export function wochiStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(key(wording));
}

/**
 * Whether a row, by its `normalizeStatusWording` wording, is one the map lists without a stage: the flight booked for
 * the parcel, before it flies. It moves nothing, so the parcel keeps the stage of the scan before it.
 */
export const isWochiNotice = (wording: string): boolean => WORDINGS.unstaged(key(wording));

// Why each wording listed without a stage has none.
const NOTES = new Map(statuses.entries.filter((entry) => entry.stage === null)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.note] as const));

export const statusMap: CarrierStatusMap = { stage: wochiStage, gaps: [], gapNote: (_code, wording) => NOTES.get(key(wording)) };
