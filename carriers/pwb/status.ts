import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);
// The last-mile partner's facility by its code, letters then digits: "Parcel received by ABC01."
const PARTNER_FACILITY = /^(parcel received by )[a-z]{2,5}\d{1,4}\.$/;

/**
 * The stage PWB's map gives a row, by its `normalizeStatusWording` wording, the last-mile partner's facility code as an
 * ellipsis. The day of the flight the parcel is loaded for ("预计配载航班11月11日,Expected flight on November 11th") has
 * none: it keeps the stage of the row before it (`transportForecast`).
 * A row's kind code, when it has one, groups many wordings and decides nothing.
 */
export function pwbStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(wording.replace(PARTNER_FACILITY, '$1….'));
}

export const statusMap: CarrierStatusMap = { stage: pwbStage, gaps: [] };
