import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** SBS Sokuhai's wordings, which carry no code: the parcel's status and the labels of its steps. */
const WORDINGS: ReadonlyMap<string, Stage> = new Map((statuses.entries as readonly { wording: string; stage: string }[])
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The stage SBS Sokuhai's map gives a wording in `normalizeStatusWording` form; one it does not list has none. */
export function sbsMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(wording);
}

/** A status's or a step's stage: the map, else the shared wording rules, else nothing. */
export function sbsStage(wording: string): ClassifiedWording | null {
  const mapped = sbsMappedStage(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => sbsMappedStage(wording),
  gaps: [],
};
