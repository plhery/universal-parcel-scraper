import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The scan wordings seen from the tracker, by the stage each means.
const ENTRIES: readonly { code: string; stage: string }[] = statuses.entries;
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.map((entry) => [normalizeStatusWording(entry.code), entry.stage as Stage]));

/** The stage a wording has in the tracker, or undefined for one not seen. */
export const parceljetMappedStage = (wording: string): Stage | undefined => WORDINGS.get(normalizeStatusWording(wording));

/** A scan's stage: its wording as the tracker words it, else the shared wording rules, else nothing. */
export function parceljetStage(wording: string): ClassifiedWording | null {
  const mapped = parceljetMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => parceljetMappedStage(wording),
  gaps: [],
  wholeWording: true,
};
