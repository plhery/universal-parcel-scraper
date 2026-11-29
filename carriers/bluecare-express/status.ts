import { classifyWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The progress bar's label and the scans by their wording: the delivering carrier's, as the
// page copies them from its tracking page.
const BY_WORDING: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

export const bluecareMappedStage = (wording: string): Stage | undefined => BY_WORDING.get(normalizeStatusWording(wording));

/** A wording's stage: the map, else the shared wording rules, else none. */
export function bluecareStage(wording: string): { stage: Stage; source: string } | undefined {
  const mapped = bluecareMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? undefined : worded;
}

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => bluecareMappedStage(wording), gaps: [] };
