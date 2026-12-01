import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The load statuses of Hyperion TMS, which every broker on it shares: the ones the vendor's API
 * documentation lists, and the spaced form its tracking reply gives.
 */
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map(
  (entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage],
));

/** The stage the map gives a load status. */
export const hyperionMappedStage = (wording: string): Stage | undefined => STAGES.get(normalizeStatusWording(wording));

/** A load status's stage: the map, else the shared wording rules, else nothing. */
export function hyperionStage(wording: string): ClassifiedWording | null {
  const mapped = hyperionMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Every Hyperion TMS broker's map. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => hyperionMappedStage(wording),
  gaps: [],
};
