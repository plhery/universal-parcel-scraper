import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { CTTYEX_NOT_FOUND, cttyexMappedStage } from '../cttyex/status.js';

// The tracker can write the destination's town in lower case, which the parser does not take for a place, so the town
// stays in the wording: "Arrive <town>, at the sorting and distribution center", "<town>, package is on the way", and
// "<town>, <postcode>, Delivered". The map reads such a row by the system's wording after the
// town; the town recorded as "…" reads the same.
const ARRIVE_TOWN = /^(arrive) [^,]{1,80}, (at .+)$/u;
const TOWN_FIRST = /^[\p{L}\p{M} .'’()…-]{1,80},(?: ?,)* ?(\S.*)$/u;

/** A row's `normalizeStatusWording` wording without the town the tracker left at its start. */
function withoutTown(wording: string): string {
  return ARRIVE_TOWN.test(wording) ? wording.replace(ARRIVE_TOWN, '$1 $2') : wording.replace(TOWN_FIRST, '$1');
}

/**
 * The stage a row's wording or the summary's status gets: Huiyangda's tracker is CTTYEX's system, which shows no
 * codes, so CTTYEX's map reads it, whole or after the town the tracker left at its start.
 */
export function huiyangdaMappedStage(wording: string): Stage | undefined {
  const key = normalizeStatusWording(wording);
  return cttyexMappedStage(key) ?? cttyexMappedStage(withoutTown(key));
}

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function huiyangdaStage(wording: string): ClassifiedWording | null {
  const mapped = huiyangdaMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The system's status for a number it does not know, in Chinese and in English. */
export const HUIYANGDA_NOT_FOUND = CTTYEX_NOT_FOUND;

/** What the map says about one scan or summary, by its wording: the tracker shows no codes. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : huiyangdaMappedStage(wording)),
  gaps: HUIYANGDA_NOT_FOUND.map((wording) => ({ wording: normalizeStatusWording(wording),
    note: 'The tracker\'s status for a number it does not know, which the adapter reads as not found; never a scan.' })),
};
