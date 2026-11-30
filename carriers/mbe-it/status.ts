import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording?: string; readonly stage?: string; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/** The hub's own codes for a scan, `mbeCode`, which it writes beside the courier's wording. */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.code && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
/** Couriers' wordings the hub relays. */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => !entry.code && entry.wording && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording!), entry.stage as Stage]));

/**
 * A scan's stage: the courier's wording from the map, else the shared wording rules, which tell a
 * courier's out-for-delivery scan from its transit ones, else the hub's own code, else nothing.
 */
export function mbeHubStage(wording: string, code: string): ClassifiedWording | null {
  const mapped = WORDINGS.get(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  if (worded.source !== 'none') return worded;
  const coded = CODES.get(code);
  return coded ? { stage: coded, source: 'carrier_map' } : null;
}

/** What the map says about a scan's code or a courier's wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : WORDINGS.get(wording)),
  gaps: ENTRIES.filter((entry) => entry.code && !entry.stage).map((entry) => ({ code: entry.code!, note: entry.note! })),
};
