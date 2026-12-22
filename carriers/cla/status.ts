import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

/** The stage CLA's map gives a row, by its `normalizeStatusWording` wording. A row's kind code decides nothing. */
export const claStage = (_code: string | null, wording: string): Stage | undefined => WORDINGS.stage(wording);

/** The English the adapter shows for a row worded in Chinese, or in both languages. */
export const claEnglish = (_code: string | null, wording: string): string | undefined => WORDINGS.english(wording);

export const statusMap: CarrierStatusMap = { stage: claStage, gaps: [] };
