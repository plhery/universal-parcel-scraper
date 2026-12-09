import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// USPS's status followed by its sentence, which names the facility, day and time: "On the Way, Arrived at USPS
// Facility -> Your item arrived at our USPS facility in …". The status before the arrow, without USPS's category before
// it, takes its own entry.
const USPS_SENTENCE = /^(?:on the way, )?(.+?) -> your (?:item|package)\b/;

/** The stage DYJ Express's map gives a row, by its `normalizeStatusWording` wording. A row's kind code decides nothing. */
export function dyjExpressStage(_code: string | null, wording: string): Stage | undefined {
  const status = USPS_SENTENCE.exec(wording)?.[1];
  return WORDINGS.stage(wording) ?? (status === undefined ? undefined : WORDINGS.stage(status));
}

export const statusMap: CarrierStatusMap = { stage: dyjExpressStage, gaps: [] };
