/**
 * Changwoo Air's rows: a code (`ARRIVE_TYPE`) and a text naming the place. The code gives the stage, as the place
 * in the text changes with the line; a code the map does not know goes through the shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code === null ? undefined : STAGES.get(code)),
  gaps: [],
};

/** A row's stage, by its code in `statuses.json`, else by the shared wording rules, or none. */
export function changwooStage(code: string, description: string): ClassifiedWording | null {
  const stage = STAGES.get(code);
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}
