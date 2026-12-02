import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

export const ENTRIES: readonly { readonly wording: string; readonly stage: string }[] = statuses.entries;
const WORDINGS = new Map<string, Stage>(ENTRIES.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

// The landing row names the state and the airport, and the US warehouse's row the state and the
// warehouse's town, which the map holds as "…".
const PLACES = [/^(arrived at us )[a-z]{2} .{1,80}( airport)$/, /^(your item arrived at us )[a-z]{2} .{1,80}( warehouse)$/];

/**
 * The stage SPT Express's map gives a row, by its `normalizeStatusWording` wording. A row's kind
 * code, when it has one, groups many wordings and decides nothing.
 */
export function sptexpStage(_code: string | null, wording: string): Stage | undefined {
  const place = PLACES.find((pattern) => pattern.test(wording));
  return WORDINGS.get(place ? wording.replace(place, '$1…$2') : wording);
}

export const statusMap: CarrierStatusMap = { stage: sptexpStage, gaps: [] };
