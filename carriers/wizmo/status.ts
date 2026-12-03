import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The status codes the tracking page's script names, as statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .flatMap((entry): [string, Stage][] => (entry.stage ? [[entry.code, entry.stage as Stage]] : [])));

/** The tracker's Error status, which the page shows on none of its steps. */
export const ERROR_CODE = 'ERROR';

/** The stage of a status code, upper case. */
export const wizmoCodeStage = (code: string): Stage | undefined => CODES.get(code);

/** An event's stage: its wording by the shared rules, else its status code. */
export function wizmoEventStage(code: string, wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  if (worded.source !== 'none') return worded;
  const coded = CODES.get(code);
  return coded ? { stage: coded, source: 'carrier_map' } : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code.toUpperCase()) : undefined),
  gaps: [{ code: ERROR_CODE, note: 'The tracking page shows ERROR on none of its steps: it names no step of the parcel.' }],
};
