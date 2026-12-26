/**
 * Shengtong's rows: a scan type, such as 发柜, which gives the stage; a type the map does not know goes through the
 * shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code: string; readonly stage: string | null; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;
const STAGES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.stage).map((entry) => [entry.code, entry.stage as Stage]));
// A scan type that only announces a step, such as 预计清关, the clearance expected.
const NOTICES = ENTRIES.flatMap((entry) => (entry.stage ? [] : [{ code: entry.code, note: entry.note ?? '' }]));

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code === null ? undefined : STAGES.get(code)),
  gaps: NOTICES,
};

/** A row's stage, by its scan type in `statuses.json`, else by the shared wording rules, or none. */
export function shengtongStage(type: string): ClassifiedWording | null {
  const stage = STAGES.get(type);
  if (stage) return { stage, source: 'carrier_map' };
  if (NOTICES.some(({ code }) => code === type)) return null;
  const worded = classifyWording(type, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}
