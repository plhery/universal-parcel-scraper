import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// Milestones have a three-letter Cargo-IMP code, US customs messages a code of two characters.
const CODED: ReadonlyMap<string, Stage | null> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage | null]));

/** The stage of a milestone or customs message from its code, else from the shared rules on its wording. */
export function unitedStage(code: string, wording: string): ClassifiedWording | null {
  const stage = CODED.get(code);
  if (stage) return { stage, source: 'carrier_map' };
  if (stage === null) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODED.get(code.toUpperCase()) ?? undefined : undefined),
  gaps: statuses.entries.filter((entry) => entry.stage === null).map((entry) => ({ code: entry.code, note: entry.note ?? '' })),
};
