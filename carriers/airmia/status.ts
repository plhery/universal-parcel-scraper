import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

/**
 * The stage Airmia's map gives a row, by its `normalizeStatusWording` wording. Wordings it does not
 * list are left to the shared wording rules.
 */
export function airmiaStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(wording);
}

/** Whether a row is a note of the platform's own, which moves nothing and keeps the stage of the scan before it. */
export const isAirmiaNotice = (_code: string | null, wording: string): boolean => WORDINGS.unstaged(wording);

export const statusMap: CarrierStatusMap = {
  stage: airmiaStage,
  gaps: statuses.entries.flatMap(({ wording, stage, note }) => (stage === null && note ? [{ wording: normalizeStatusWording(wording), note }] : [])),
};
