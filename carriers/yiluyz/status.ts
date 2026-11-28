import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * Yilu Yunzhuan's rows are Chinese wordings without a code, the same for every parcel on a batch. The map is
 * the wordings recorded in `statuses.json`, as the reader keeps them.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** A row's stage by its wording in the map, else by the shared wording rules, or none. */
export function yiluyzStage(description: string): ClassifiedWording | null {
  const stage = WORDINGS.get(normalizeStatusWording(description));
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => WORDINGS.get(wording),
  gaps: [],
  wholeWording: true,
};
