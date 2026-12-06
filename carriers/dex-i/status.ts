import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * DEX-I's scans are its own Chinese wordings without codes, the same for its air and sea lines. The map
 * stages the ones its replies show, recorded in `statuses.json`; the shared rules read the rest.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.wording && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** An estimated arrival, written while the container is at sea or in port: it moves nothing. */
export const ESTIMATE_WORDING = '预计到达';
/**
 * "Returned to the sender", seen at the Guangzhou warehouse before its receipt scan on a parcel that was
 * then shipped and delivered.
 */
export const RETURN_WORDING = '退回发货人';

/** The stage DEX-I's map gives a scan's wording. */
export function dexIStage(wording: string): Stage | undefined {
  return WORDINGS.get(normalizeStatusWording(wording));
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => dexIStage(wording),
  gaps: [
    { wording: ESTIMATE_WORDING, note: 'An estimated arrival written while the container is at sea or in port, not a movement: the parcel keeps the stage it had.' },
    { wording: RETURN_WORDING, note: 'Seen at the origin warehouse before its receipt scan on a parcel DEX-I then shipped and delivered, so it does not show the parcel going back.' },
  ],
};
