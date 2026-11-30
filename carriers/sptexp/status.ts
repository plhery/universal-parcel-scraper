import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

export const ENTRIES: readonly { readonly wording: string; readonly stage: string }[] = statuses.entries;
const WORDINGS = new Map<string, Stage>(ENTRIES.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

// The landing row names the state and the airport, which the map holds as "…".
const AIRPORT = /^(arrived at us )[a-z]{2} .{1,80}( airport)$/;

/**
 * The stage SPT Express's map gives a row, by its `normalizeStatusWording` wording. A row's kind
 * code, when it has one, groups many wordings and decides nothing.
 */
export function sptexpStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.get(wording.replace(AIRPORT, '$1…$2'));
}

export const statusMap: CarrierStatusMap = { stage: sptexpStage, gaps: [] };
