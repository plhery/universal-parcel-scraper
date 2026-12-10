import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The tracker's event names (`TracksEventName`), read whole.
const stages = new Map<string, Stage>();
const gaps: { code: string; note: string }[] = [];
for (const entry of statuses.entries as { code: string; stage?: string; unmapped?: boolean; note?: string }[]) {
  const key = normalizeStatusWording(entry.code);
  if (entry.stage) stages.set(key, entry.stage as Stage);
  else if (entry.unmapped) gaps.push({ code: key, note: entry.note ?? '' });
}

/** The stage of an event name; undefined for one the map does not know. */
export function skynetPkStage(name: string): Stage | undefined {
  return stages.get(normalizeStatusWording(name));
}

export const statusMap: CarrierStatusMap = {
  codeKey: normalizeStatusWording,
  stage: (code) => (code ? skynetPkStage(code) : undefined),
  gaps,
};
