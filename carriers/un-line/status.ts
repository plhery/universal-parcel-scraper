import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The tracker's activities, read whole: the page gives them no code.
const stages = new Map<string, Stage>();
const gaps: { wording: string; note: string }[] = [];
for (const entry of statuses.entries as { wording: string; stage?: string; unmapped?: boolean; note?: string }[]) {
  const key = normalizeStatusWording(entry.wording);
  if (entry.stage) stages.set(key, entry.stage as Stage);
  else if (entry.unmapped) gaps.push({ wording: key, note: entry.note ?? '' });
}

/** The stage of an activity; undefined for one the map does not know. */
export function unLineStage(activity: string): Stage | undefined {
  return stages.get(normalizeStatusWording(activity));
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code === null ? unLineStage(wording) : undefined),
  gaps,
  wholeWording: true,
};
