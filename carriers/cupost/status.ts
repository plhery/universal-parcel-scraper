import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * The step names the result page shows: CUpost's own four steps, its summary scans and the
 * scans it relays from the delivering network, all in `statuses.json`. The page gives no code.
 */
const BY_WORDING: ReadonlyMap<string, Stage> = new Map(ENTRIES
  .flatMap((entry) => entry.stage ? [[normalizeStatusWording(entry.wording), entry.stage as Stage] as const] : []));

/** The stage CUpost's map gives a step name. */
export function cupostMappedStage(wording: string): Stage | undefined {
  return BY_WORDING.get(normalizeStatusWording(wording));
}

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function cupostStage(wording: string): ClassifiedWording | null {
  const mapped = cupostMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about one scan, by its step name. */
export const statusMap: CarrierStatusMap = {
  wholeWording: true,
  stage: (_code, wording) => cupostMappedStage(wording),
  gaps: [],
};
