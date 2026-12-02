import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** Big Smart's event codes and its tracker's stage titles, as its statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.code !== undefined && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.code === undefined && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/**
 * An event's stage: its code, else its wording as Big Smart's tracker names it, else the shared
 * rules on its Spanish or English activity. Null when nothing reads it.
 */
export function bigSmartStage(code: string | null, wording: string): ClassifiedWording | null {
  const mapped = (code ? CODES.get(code) : undefined) ?? WORDINGS.get(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : WORDINGS.get(normalizeStatusWording(wording))),
  gaps: [],
};
