import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The Onro platform's order statuses, as statuses.json records them from the tracker's script. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** The stage an Onro order status gives. */
export const onroStatusStage = (code: string): Stage | undefined => CODES.get(code);

/** An event's stage by its wording: Onro's events carry no status code. */
export function onroEventStage(wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? onroStatusStage(code) : undefined),
  gaps: [],
};
