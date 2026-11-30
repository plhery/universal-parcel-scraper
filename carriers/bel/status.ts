/**
 * BEL's rows are its own, in English and Russian, up to the hand-over in Moscow, then CDEK's
 * scans in Russian for the leg in Russia. Each wording seen is in `statuses.json`; another goes
 * through the shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage: string }
const ENTRIES: readonly Entry[] = statuses.entries;
const MAP: ReadonlyMap<string, Stage> = new Map(ENTRIES.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => MAP.get(normalizeStatusWording(wording)), gaps: [] };

/** A row's stage, by its wording in `statuses.json`, else by the shared wording rules, or none. */
export function belStage(description: string): ClassifiedWording | null {
  const stage = MAP.get(normalizeStatusWording(description));
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}
