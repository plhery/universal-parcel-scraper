import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The tracker's status codes and its scan wording, as its statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.code !== undefined && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.code === undefined && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The status code of a number X-TRAC does not hold. */
export const NOT_FOUND_CODE = '0';

/** The stage X-TRAC gives a parcel's status code. */
export const xtracCodeStage = (code: string): Stage | undefined => CODES.get(code);

/** Whether the wording is one of X-TRAC's own, such as the label created that its example scan gives as a place. */
export const isXtracWording = (wording: string): boolean => WORDINGS.has(normalizeStatusWording(wording));

/** A scan's stage: X-TRAC's own wording, else the shared rules, else nothing. */
export function xtracStage(wording: string): ClassifiedWording | null {
  const mapped = WORDINGS.get(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? xtracCodeStage(code) : WORDINGS.get(normalizeStatusWording(wording))),
  gaps: [{ code: NOT_FOUND_CODE, note: 'The code of a number X-TRAC does not hold: no parcel, so no stage.' }],
};
