import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { imileLabelledStage } from '../imile/status.js';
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
 * The tracker's own rows without a code, by their `normalizeStatusWording` wording: its pickup, flight and
 * clearance, in Chinese or English, its arrival at and departure from a facility abroad, in Chinese, and the
 * delivering network's round, in Chinese.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.flatMap((entry) => entry.code ? [] : [[normalizeStatusWording(entry.wording), entry.stage as Stage]]));

/**
 * The stage of a row without a code: its whole wording, else iMile's sentence after iMile's step label, as the
 * tracker relays iMile's scans abroad ("Delivery, Your order has assigned delivery drvier."). Null for an iMile
 * scan that moves nothing.
 */
const uncodedStage = (wording: string): Stage | null | undefined => WORDINGS.get(normalizeStatusWording(wording)) ?? imileLabelledStage(wording);

/** A scan's stage: its code or its wording, else the shared wording rules, else nothing. */
export function komonStage(wording: string, code = ''): ClassifiedWording | null {
  const mapped = code ? CODES.get(code) : uncodedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (mapped === null) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about a scan, by its code, or by its wording when it has none. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : uncodedStage(wording) ?? undefined),
  gaps: [],
  gapNote: (code, wording) => (!code && imileLabelledStage(wording) === null
    ? 'A line iMile relays that moves nothing, such as a stock count: the parcel keeps the stage it had.' : undefined),
};
