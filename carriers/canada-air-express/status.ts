import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The scans Canada Air Express's sentences are built around, as `statuses.json` records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** A row's stage: the shared rules' reading of its sentence first, else its scan's stage by the map, else nothing. */
export function canadaAirStage(code: string | undefined, wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  if (worded.source !== 'none') return worded;
  const mapped = code ? CODES.get(code) : undefined;
  return mapped ? { stage: mapped, source: 'carrier_map' } : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: [],
};
