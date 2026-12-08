import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The scans ARK Express's sentences are built around, as `statuses.json` records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/**
 * A row's stage: its scan's stage by the map first, as the Chinese courier's collection after
 * clearance moves the parcel on rather than taking it in, else the shared rules' reading of its
 * sentence, else nothing.
 */
export function arkStage(code: string | undefined, wording: string): ClassifiedWording | null {
  const mapped = code ? CODES.get(code) : undefined;
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: [],
};
