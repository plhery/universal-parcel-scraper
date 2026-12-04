import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** Nord Wheel's status wording, as its statuses.json records it: its tracker's, and its API's by the same words. */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** A status's stage: Nord Wheel's own wording, else the shared rules, else nothing. */
export function nordWheelStage(wording: string): ClassifiedWording | null {
  const mapped = WORDINGS.get(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

// The tracker gives no status codes; its wording alone is mapped.
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => WORDINGS.get(normalizeStatusWording(wording)),
  gaps: [],
};
