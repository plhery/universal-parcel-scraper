/**
 * Longmao International's rows: its Shenzhen transit centre's in Chinese, then the English rows of the
 * line abroad, such as UBI Smart Parcel's and NZ Post's on the line to New Zealand, all without codes.
 * A row the map does not know goes through the shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap, type IntentionalStatusGap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage: string | null; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
// A record that moves nothing, listed without a stage: it keeps the stage of the scan before it.
const GAPS: readonly IntentionalStatusGap[] = ENTRIES.filter((entry) => entry.stage === null)
  .map((entry) => ({ wording: normalizeStatusWording(entry.wording), note: entry.note! }));
const NOTICES: ReadonlySet<string> = new Set(GAPS.map((gap) => gap.wording!));

/** A row's stage: the map, else the shared wording rules, else none. A notice the map lists has none. */
export function longmaoStage(description: string): ClassifiedWording | null {
  const wording = normalizeStatusWording(description);
  const mapped = WORDINGS.get(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (NOTICES.has(wording)) return null;
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}

/** What the map says about a row's wording; the rows carry no code. */
export const statusMap: CarrierStatusMap = { stage: (code, wording) => (code ? undefined : WORDINGS.get(wording)), gaps: GAPS };
