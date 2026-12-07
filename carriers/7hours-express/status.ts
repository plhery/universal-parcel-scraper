import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface StatusEntry { readonly wording: string; readonly stage: string }

// The tracker words each row without a code, so the map reads the wording whole. Only the
// wordings statuses.json records get a stage; any other stays unmapped.
const STAGES: ReadonlyMap<string, Stage> = new Map((statuses.entries as readonly StatusEntry[])
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** A row's stage by its whole wording, or undefined for a wording statuses.json does not record. */
export function sevenHoursStage(wording: string): Stage | undefined {
  return STAGES.get(normalizeStatusWording(wording));
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => STAGES.get(wording),
  gaps: [],
  wholeWording: true,
};
