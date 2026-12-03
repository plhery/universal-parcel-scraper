import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The tracker's status codes, as its statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** The stage TDV Group gives a status code. */
export const tdvCodeStage = (code: string): Stage | undefined => CODES.get(code);

/** A step's stage: its code, else the shared rules on its wording, else nothing. */
export function tdvStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = code ? CODES.get(code) : undefined;
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: [],
};
