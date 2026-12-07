import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

/**
 * The stage Xinshi Tongda International's map gives a row, by its `normalizeStatusWording` wording: the platform's own
 * rows, as its other tenants write them, or the English the adapter shows for them. A row's kind code decides nothing.
 */
export function xinshiTongdaStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(wording);
}

/** The English the adapter shows for a row the platform words only in Chinese, by its `normalizeStatusWording` wording. */
export const xinshiTongdaEnglish = (_code: string | null, wording: string): string | undefined => WORDINGS.english(wording);

export const statusMap: CarrierStatusMap = { stage: xinshiTongdaStage, gaps: [] };
