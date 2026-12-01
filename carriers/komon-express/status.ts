import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording: string; readonly stage: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * Komon files each milestone with a code of its own, whatever the wording:
 * its steps in China in its English, and the delivering network's in that
 * network's. The map is the codes recorded in `statuses.json`.
 */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.flatMap((entry) => entry.code ? [[entry.code, entry.stage as Stage]] : []));
/**
 * The tracker's own rows without a code, by their `normalizeStatusWording` wording: its arrival at and departure from a
 * facility abroad, in Chinese, and its flight's departure and landing, in English.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.flatMap((entry) => entry.code ? [] : [[normalizeStatusWording(entry.wording), entry.stage as Stage]]));

/** A scan's stage: its code or its whole wording, else the shared wording rules, else nothing. */
export function komonStage(wording: string, code = ''): ClassifiedWording | null {
  const mapped = CODES.get(code) ?? (code ? undefined : WORDINGS.get(normalizeStatusWording(wording)));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about a scan, by its code. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : WORDINGS.get(normalizeStatusWording(wording))),
  gaps: [],
};
