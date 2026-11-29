import { classifyWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The page's heading by the number of the animation drawn beside it; the scans by their wording,
// which is the delivering carrier's own.
const BY_CODE: ReadonlyMap<string, Stage> = new Map(statuses.entries.flatMap((entry) => ('code' in entry && entry.code
  ? [[entry.code, entry.stage as Stage] as const] : [])));
const BY_WORDING: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

export const postaBezHranicMappedStage = (code: string | null | undefined, wording: string): Stage | undefined =>
  (code ? BY_CODE.get(code) : undefined) ?? BY_WORDING.get(normalizeStatusWording(wording));

/** A wording's stage: the map, else the shared wording rules, else none. */
export function postaBezHranicStage(code: string | null, wording: string): { stage: Stage; source: string } | undefined {
  const mapped = postaBezHranicMappedStage(code, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? undefined : worded;
}

export const statusMap: CarrierStatusMap = { stage: (code, wording) => postaBezHranicMappedStage(code, wording), gaps: [] };
