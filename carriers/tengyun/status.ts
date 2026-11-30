import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// The line's row on the hand-over names FedEx's number: "in transit via fedex tracking number:…". The number becomes an ellipsis.
const HANDOVER = /^(in transit via fedex tracking number: ?)[a-z0-9]{6,40}$/;

/** The wording a row is listed under: a number stands as "…". */
const key = (wording: string): string => wording.replace(HANDOVER, '$1…');

/** The stage Tengyun's map gives a row, by its `normalizeStatusWording` wording. A row's kind code decides nothing. */
export function tengyunStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(key(wording));
}

/** The English the adapter shows for a row the tracker words only in Chinese. */
export function tengyunEnglish(_code: string | null, wording: string): string | undefined {
  return WORDINGS.english(key(wording));
}

/**
 * Whether a row, by its `normalizeStatusWording` wording, is one the map lists without a stage: FedEx's note that it
 * has the label's data, written after it already carries the parcel. It keeps the stage of the scan before it.
 */
export const isTengyunNotice = (wording: string): boolean => WORDINGS.unstaged(key(wording));

// Why each wording listed without a stage has none, by its wording and its English.
const NOTES = new Map(statuses.entries.filter((entry) => entry.stage === null).flatMap((entry) =>
  [entry.wording, ...(entry.english ? [entry.english] : [])].map((wording) => [normalizeStatusWording(wording), entry.note] as const)));

export const statusMap: CarrierStatusMap = { stage: tengyunStage, gaps: [], gapNote: (_code, wording) => NOTES.get(key(wording)) };
