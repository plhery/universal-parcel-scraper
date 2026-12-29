import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording: string; readonly stage: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/** One code can come with several wordings, "Flight Landed" and "Arrived at Sort Facility" for `201`, but means one stage. */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.code)
  .map((entry) => [entry.code!, entry.stage as Stage]));
/** The words the page heads a parcel with, for a reply that holds no scans. */
const HEADLINES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => !entry.code)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** A scan's stage: by its code, or by its words under a code not seen before. */
export function walmartStage(code: string, words: string): ClassifiedWording | null {
  const mapped = code ? CODES.get(code) : HEADLINES.get(normalizeStatusWording(words));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(words, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : HEADLINES.get(wording)),
  gaps: [],
};
