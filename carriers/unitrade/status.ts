import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The event types of the tracking page's script, with the page's English label or the type's own name; one the script
// does not name has no wording.
const CODED: ReadonlyMap<string, { stage: Stage; wording?: string | undefined }> = new Map(statuses.entries
  .map((entry) => [entry.code, { stage: entry.stage as Stage, wording: entry.wording }]));

export const unitradeCodeStage = (code: string): Stage | undefined => CODED.get(code)?.stage;
export const unitradeStatusText = (code: string): string | undefined => CODED.get(code)?.wording;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODED.get(code)?.stage : undefined),
  gaps: [],
};
