import type { ClassifiedWording, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// Daiichi's history rows, by the step they name or else their heading, and its states, as the page's
// title words them. The tracker shows no codes, and the shared wording rules read no Japanese, so a
// wording not listed has no stage.
const STAGES = new Map<string, Stage>(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The stage Daiichi's map gives a history row or a state. */
export function daiichiMappedStage(wording: string): Stage | undefined {
  return STAGES.get(normalizeStatusWording(wording));
}

/** A history row's or a state's stage from the map, else nothing. */
export function daiichiStage(wording: string): ClassifiedWording | null {
  const stage = daiichiMappedStage(wording);
  return stage ? { stage, source: 'carrier_map' } : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => STAGES.get(wording),
  gaps: [],
};
