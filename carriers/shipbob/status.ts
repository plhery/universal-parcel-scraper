import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording: string; readonly stage: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * ShipBob files each scan of the last-mile carrier under one of its own steps and keeps the carrier's
 * words beside it. `statuses.json` holds the steps, and carriers' words that the shared rules read
 * otherwise or not at all.
 */
const STEPS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.code)
  .map((entry) => [normalizeStatusWording(entry.code!), entry.stage as Stage]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => !entry.code)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** What the carrier's words may say more exactly than the step they come under. */
const REFINED: Partial<Record<Stage, ReadonlySet<Stage>>> = {
  in_transit: new Set(['accepted', 'customs', 'ready_for_pickup', 'failed_attempt', 'exception', 'returned']),
  out_for_delivery: new Set(['ready_for_pickup', 'failed_attempt']),
  failed_attempt: new Set(['ready_for_pickup', 'returned']),
  exception: new Set(['customs', 'ready_for_pickup', 'failed_attempt', 'returned']),
  delivered: new Set(['ready_for_pickup', 'returned']),
};

/** A scan's stage: ShipBob's step, unless the carrier's words say more; by the words alone for a step it has not shown before. */
export function shipbobStage(step: string, words: string): ClassifiedWording | null {
  const filed = STEPS.get(normalizeStatusWording(step));
  const own = WORDINGS.get(normalizeStatusWording(words));
  const read = own ? { stage: own, source: 'carrier_map' } : words ? classifyWording(words, 'in_transit') : null;
  const worded = read && read.source !== 'none' ? read : null;
  if (!filed) return worded;
  return worded && REFINED[filed]?.has(worded.stage) ? worded : { stage: filed, source: 'carrier_map' };
}

/** What the map says about a scan under one of ShipBob's steps, or about a step's name or a carrier's words that come without one. */
export const statusMap: CarrierStatusMap = {
  wholeWording: true,
  stage: (code, wording) => {
    if (!code) return WORDINGS.get(wording) ?? STEPS.get(wording);
    return STEPS.has(normalizeStatusWording(code)) ? shipbobStage(code, wording)?.stage : undefined;
  },
  gaps: [],
};
