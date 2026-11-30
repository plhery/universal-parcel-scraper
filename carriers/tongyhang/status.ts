import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

/** The stage Tongyhang's map gives a row, by its `normalizeStatusWording` wording. A row's kind code decides nothing. */
export function tongyhangStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(wording);
}

/**
 * Whether a row is the destination post's record of the label, which the tracker copies after the line's
 * own first scan: a notice, no movement.
 */
export const isTongyhangNotice = (_code: string | null, wording: string): boolean => WORDINGS.unstaged(wording);

const NOTICE_NOTE = 'The destination post\'s record of the label, copied while Tongyhang has the parcel: no movement, so the parcel keeps the stage of the scan before it.';

export const statusMap: CarrierStatusMap = { stage: tongyhangStage, gaps: [],
  gapNote: (code, wording) => (isTongyhangNotice(code, wording) ? NOTICE_NOTE : undefined) };
