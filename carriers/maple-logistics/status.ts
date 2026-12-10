import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The tracker's step states, read whole: the action gives them no code.
const stages = new Map<string, Stage>();
const gaps: { wording: string; note: string }[] = [];
for (const entry of statuses.entries as { wording: string; stage?: string; unmapped?: boolean; note?: string }[]) {
  const key = normalizeStatusWording(entry.wording);
  if (entry.stage) stages.set(key, entry.stage as Stage);
  else if (entry.unmapped) gaps.push({ wording: key, note: entry.note ?? '' });
}

/** The stage of a step's state; undefined for one the map does not know. */
export function mapleStage(state: string): Stage | undefined {
  return stages.get(normalizeStatusWording(state));
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code === null ? mapleStage(wording) : undefined),
  gaps,
  wholeWording: true,
};
