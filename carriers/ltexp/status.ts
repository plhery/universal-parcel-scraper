import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

/** The stage Letian's map gives a row's wording, in Chinese or in the English the adapter shows for it. */
export function ltexpStage(wording: string): Stage | undefined {
  return wording ? WORDINGS.stage(normalizeStatusWording(wording)) : undefined;
}

/** The English the adapter shows for a row the tracker words in Chinese. */
export function ltexpEnglish(wording: string): string | undefined {
  return wording ? WORDINGS.english(normalizeStatusWording(wording)) : undefined;
}

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => WORDINGS.stage(wording), gaps: [] };
