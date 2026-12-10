import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The tracker's events, read whole: the page gives them no code.
const stages = new Map<string, Stage>();
const gaps: { wording: string; note: string }[] = [];
for (const entry of statuses.entries as { wording: string; stage?: string; unmapped?: boolean; note?: string }[]) {
  const key = normalizeStatusWording(entry.wording);
  if (entry.stage) stages.set(key, entry.stage as Stage);
  else if (entry.unmapped) gaps.push({ wording: key, note: entry.note ?? '' });
}

/** The stage of an event; undefined for one the map does not know or leaves without a stage. */
export function tritonStage(event: string): Stage | undefined {
  return stages.get(normalizeStatusWording(event));
}

/** Whether the map leaves an event without a stage on purpose: a notice filed after the delivery. */
export function tritonNotice(event: string): boolean {
  const key = normalizeStatusWording(event);
  return gaps.some((gap) => gap.wording === key);
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code === null ? tritonStage(wording) : undefined),
  gaps,
  wholeWording: true,
};
