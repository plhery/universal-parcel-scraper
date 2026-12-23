import type { Stage } from '../../core/status/index.js';
import { englishHalf, englishHalves, statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// A row in both languages counts under its English half too, which is what the adapter shows.
const WORDINGS = statusWordings([...statuses.entries, ...englishHalves(statuses.entries)]);

/** The stage Dingxin Yuntong's map gives a row, by its `normalizeStatusWording` wording. A row's kind code decides nothing. */
export function dingxinYuntongStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(wording);
}

/** The English the adapter shows: the English half of a row in both languages, or the map's for one in Chinese alone. */
export function dingxinYuntongEnglish(_code: string | null, wording: string, shown: string): string | undefined {
  return englishHalf(shown) ?? WORDINGS.english(wording);
}

export const statusMap: CarrierStatusMap = { stage: dingxinYuntongStage, gaps: [] };
