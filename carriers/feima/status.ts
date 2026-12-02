import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = new Map<string, Stage>(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

// The processing row names the city it happened in: "Processed at <city>". The map holds the city as "…".
const PROCESSED_AT = /^(processed at ).{1,60}$/;

/**
 * The stage Feima's map gives a row, by its `normalizeStatusWording` wording, a processing row's city as an
 * ellipsis. Wordings it does not list are left to the shared wording rules.
 */
export function feimaStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.get(wording.replace(PROCESSED_AT, '$1…'));
}

export const statusMap: CarrierStatusMap = { stage: feimaStage, gaps: [] };
