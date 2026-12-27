import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

/**
 * The stage Lianpaida's map gives a row, by its `normalizeStatusWording` wording. A row's kind code decides nothing. A
 * row that only names the day a flight is expected ("Estimated departure is December 3th") has none.
 */
export function lianpaidaStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(wording);
}

/** The English the adapter shows for a row in Chinese. */
export function lianpaidaEnglish(_code: string | null, wording: string): string | undefined {
  return WORDINGS.english(wording);
}

export const statusMap: CarrierStatusMap = { stage: lianpaidaStage, gaps: [] };
