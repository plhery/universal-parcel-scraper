import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const ENTRIES: readonly { readonly wording: string; readonly stage?: string; readonly note?: string }[] = statuses.entries;
const WORDINGS = new Map<string, Stage>(ENTRIES.filter((entry) => entry.stage).map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
const NOTICES = ENTRIES.filter((entry) => !entry.stage).map((entry) => ({ wording: normalizeStatusWording(entry.wording), note: entry.note ?? '' }));
// The row that names the delivering carrier's number, which the map lists with the number as an ellipsis.
const LAST_MILE_NUMBER = /^(last mile tracking number )[a-z0-9]{6,40}$/;
const noticeNote = (wording: string): string | undefined => {
  const key = wording.replace(LAST_MILE_NUMBER, '$1…');
  return NOTICES.find((notice) => notice.wording === key)?.note;
};

/**
 * The stage Yuanpeng's map gives one of its own rows, by its `normalizeStatusWording`
 * wording. The rows it copies from USPS are left to the shared wording rules.
 */
export function yuanpengStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.get(wording);
}

/** Whether a row, by its `normalizeStatusWording` wording, moves nothing: it keeps the stage of the scan before it. */
export const isYuanpengNotice = (wording: string): boolean => noticeNote(wording) !== undefined;

export const statusMap: CarrierStatusMap = { stage: yuanpengStage, gaps: NOTICES, gapNote: (_code, wording) => noticeNote(wording) };
