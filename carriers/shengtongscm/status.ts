/**
 * Shengtong's rows: a scan type, such as 发柜, which gives the stage; a type the map does not know goes through the
 * shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code === null ? undefined : STAGES.get(code)),
  gaps: [],
};

/** A row's stage, by its scan type in `statuses.json`, else by the shared wording rules, or none. */
export function shengtongStage(type: string): ClassifiedWording | null {
  const stage = STAGES.get(type);
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(type, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}
