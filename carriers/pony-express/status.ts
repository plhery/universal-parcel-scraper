import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The tracker's Russian wording of a scan, without the terminal it appends in brackets.
const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The stage of a scan by its Russian wording, or undefined for a wording not seen. */
export const ponyExpressStage = (wording: string): Stage | undefined => WORDINGS.get(normalizeStatusWording(wording));

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => WORDINGS.get(wording),
  gaps: [],
  wholeWording: true,
};
