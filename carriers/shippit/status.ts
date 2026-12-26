import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording: string; readonly stage?: string; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * Shippit files every report of a courier under one of its own statuses, which the tracking page
 * labels, and keeps the courier's words beside it. `statuses.json` holds the statuses with their
 * labels, and the courier's words that say more than the status they come under.
 */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.code && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
const LABELS: ReadonlyMap<string, string> = new Map(ENTRIES.filter((entry) => entry.code).map((entry) => [entry.code!, entry.wording]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => !entry.code && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** What the page calls the statuses of a customer's return to the shop, where that differs. */
const RETURN_LABELS: ReadonlyMap<string, string> = new Map(Object.entries({
  order_placed: 'Return started', despatch_in_progress: 'Return approved', ready_for_pickup: 'Awaiting pickup',
  in_transit: 'On its way back', completed: 'Return received', cancelled: 'Return cancelled',
}));

/** The page's label of a status, or nothing for a status it does not have. */
export function shippitLabel(code: string, isReturn: boolean): string | undefined {
  return (isReturn ? RETURN_LABELS.get(code) : undefined) ?? LABELS.get(code);
}

/** A report's stage: the courier's words where they say more than "on its way", else Shippit's status, else the shared rules. */
export function shippitStage(code: string, wording: string): ClassifiedWording | null {
  const said = code === 'in_transit' ? WORDINGS.get(normalizeStatusWording(wording)) : undefined;
  const mapped = said ?? CODES.get(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (LABELS.has(code)) return null;
  const worded = wording ? classifyWording(wording, 'in_transit') : null;
  return worded && worded.source !== 'none' ? worded : null;
}

/** The stage of a status by its label alone, as a universal provider relays it. */
const LABELLED: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** What the map says about a status, by its code, or about its label or a courier's words that come without one. */
export const statusMap: CarrierStatusMap = {
  wholeWording: true,
  stage: (code, wording) => (code ? CODES.get(code) : LABELLED.get(wording)),
  gaps: ENTRIES.filter((entry) => entry.code && !entry.stage).map((entry) => ({ code: entry.code!, note: entry.note ?? '' })),
};
