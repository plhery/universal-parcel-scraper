import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = new Map<string, Stage>(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
// The delivery network's city before its own wording, with no space after the comma: "Toronto,Shipment picked up by
// Canada Post". The map lists such a row with the city as "…".
const CITY = /^[a-z][a-z .'-]{0,40},(?=\S)/;

/**
 * The stage YSD Post's map gives a row, by its `normalizeStatusWording` wording. The line writes
 * English for its own steps and the destination's, with kind codes that follow no one scheme, so a
 * row's code decides nothing.
 */
export function ysdPostStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.get(wording) ?? WORDINGS.get(wording.replace(CITY, '…,'));
}

export const statusMap: CarrierStatusMap = { stage: ysdPostStage, gaps: [] };
