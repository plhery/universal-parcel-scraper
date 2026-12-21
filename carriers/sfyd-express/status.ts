import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording?: string; readonly stage?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * SFYD's first scans carry a code, whatever their wording; its later steps in
 * China and the delivering network's scans come without one, in English. The
 * map is the codes and wordings recorded in `statuses.json`.
 */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.code && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => !entry.code && entry.wording && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording!), entry.stage as Stage]));
// The flight's next stop, by the destination's airport and its place: "The next stop is … Airport in …".
const NEXT_STOP = /^the next stop is [^,]{1,60} airport in [^,]{1,40}(?:, [^,]{1,40})?$/;
// The bag that holds the parcel, scanned on the line, its number in brackets: "Grouped when client bag scanned (…)".
const BAGGED = /^grouped when client bag scanned \([^()]{1,60}\)$/;
const wordingStage = (wording: string): Stage | undefined => {
  const key = normalizeStatusWording(wording);
  return WORDINGS.get(key) ?? (NEXT_STOP.test(key) || BAGGED.test(key) ? 'in_transit' : undefined);
};

/** A scan's stage: its code, else its wording in the map, else the shared wording rules, else nothing. */
export function sfydStage(wording: string, code = ''): ClassifiedWording | null {
  const mapped = (code ? CODES.get(code) : undefined) ?? wordingStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about a scan, by its code, else by its wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : undefined) ?? wordingStage(wording),
  gaps: [],
};
