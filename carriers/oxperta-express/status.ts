import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The tracker's states, as its statuses.json records them. */
const STATES: ReadonlyMap<string, { stage: Stage; wording: string }> = new Map(statuses.entries
  .map((entry) => [entry.code, { stage: entry.stage as Stage, wording: entry.wording }]));

/** The stage Oxperta Express gives a state or a scan's code. */
export const oxpertaCodeStage = (code: string): Stage | undefined => STATES.get(code)?.stage;

/** A state as the tracking widget names it: its label, else the code in lower case with spaces. */
export const oxpertaStateLabel = (code: string): string => STATES.get(code)?.wording ?? code.toLowerCase().replaceAll('_', ' ');

/** A scan's stage: its code, else the shared rules on its wording, else nothing. */
export function oxpertaStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = code ? oxpertaCodeStage(code) : undefined;
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? oxpertaCodeStage(code) : undefined),
  gaps: [],
};
