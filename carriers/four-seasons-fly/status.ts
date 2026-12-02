import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap, IntentionalStatusGap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * Four Seasons Fly's status codes, as the tracking page's script names them. They state the parcel's status, not
 * a scan's: scans carry only their wording, which the shared rules stage.
 */
interface Entry { readonly code: string; readonly wording: string; readonly stage?: string; readonly note: string }

const STAGES = new Map<string, Stage>();
const gaps: IntentionalStatusGap[] = [];
for (const { code, stage, note } of statuses.entries as readonly Entry[]) {
  if (stage) STAGES.set(code, stage as Stage);
  else gaps.push({ code, note });
}

/** The stage of a parcel's status code; the page shows any other code as in transit, which says nothing more. */
export const fourSeasonsStage = (code: string): Stage | undefined => STAGES.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(code) : undefined),
  gaps,
};
