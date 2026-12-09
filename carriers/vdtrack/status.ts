import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording?: string; readonly stage: string }
const ENTRIES: readonly Entry[] = statuses.entries;

// A label's scan repeats its time in its wording, "Shipping label created at 9:41:07 AM", which the map reads without.
const wordingKey = (wording: string) => normalizeStatusWording(wording).replace(/ at \d{1,2}:\d{2}(?::\d{2})? [ap]m$/, '');

// The scans' wordings seen, by wording, and the page's states, by the class it styles them with.
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.flatMap((entry) => (entry.wording
  ? [[wordingKey(entry.wording), entry.stage as Stage] as const] : [])));
const STATES: ReadonlyMap<string, Stage> = new Map(ENTRIES.flatMap((entry) => (entry.code
  ? [[entry.code, entry.stage as Stage] as const] : [])));

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function vdtrackScanStage(wording: string): ClassifiedWording | null {
  const mapped = WORDINGS.get(wordingKey(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The stage of the page's state, by its class, such as `in-transit`. */
export const vdtrackStateStage = (state: string): Stage | undefined => STATES.get(state);

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? STATES.get(code) : WORDINGS.get(wordingKey(wording))),
  gaps: [],
};
