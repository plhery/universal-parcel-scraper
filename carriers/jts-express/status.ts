import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map(
  (entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage],
));

/** The stage the map gives a scan's wording. */
export const jtsMappedStage = (wording: string): Stage | undefined => STAGES.get(normalizeStatusWording(wording));

/** A scan's stage: its wording in the map, else the shared wording rules, else nothing. */
export function jtsStage(wording: string): ClassifiedWording | null {
  const mapped = jtsMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => jtsMappedStage(wording),
  gaps: [],
};
