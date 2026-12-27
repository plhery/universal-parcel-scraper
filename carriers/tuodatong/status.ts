import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// The copy the tracker writes after a wording, in Chinese or the same again: "Customs Cleared(中文:Customs Cleared)".
const COPY = /(?<=\S)\s*[(（]中文\s*[:：].*$/su;
const key = (wording: string): string => wording.replace(COPY, '');

/**
 * The stage Tuodatong's map gives a row, by its `normalizeStatusWording` wording: Tuodatong's own rows and the
 * destination courier's it copies. A row's kind code decides nothing, and wordings the map does not list are left
 * to the shared wording rules.
 */
export function tuodatongStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(key(wording));
}

/** Whether a row is a notice the map lists without a stage: the destination courier's data or its new delivery date. */
export function isTuodatongNotice(_code: string | null, wording: string): boolean {
  return WORDINGS.unstaged(key(wording));
}

export const statusMap: CarrierStatusMap = {
  stage: tuodatongStage,
  gaps: statuses.entries.filter((entry) => !entry.stage).map((entry) => ({ wording: normalizeStatusWording(entry.wording), note: entry.note! })),
};
