import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// Hey Couriers' statuses, as its tracking service words them. The service gives no codes. Its In
// Transit is the delivery round, which the shared wording rules would read as in transit, so the
// map goes first.
const STAGES = new Map<string, Stage>(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The stage Hey Couriers' map gives a status. */
export function heyCouriersMappedStage(wording: string): Stage | undefined {
  return STAGES.get(normalizeStatusWording(wording));
}

/** A status's stage from the map, else from the shared wording rules, else nothing. */
export function heyCouriersStage(wording: string): ClassifiedWording | null {
  const stage = heyCouriersMappedStage(wording);
  if (stage) return { stage, source: 'carrier_map' };
  const worded = wording.trim() ? classifyWording(wording, 'in_transit') : null;
  return worded && worded.source !== 'none' ? worded : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => STAGES.get(wording),
  gaps: [],
};
