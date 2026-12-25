import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

export const ENTRIES: readonly { readonly code?: string; readonly wording: string; readonly stage: string | null }[] = statuses.entries;
const WORDINGS = statusWordings(ENTRIES);
// The partner's sorting centre in China, by whichever town: the map lists the words before it.
const SORTING_CENTRE = /^(parcel (?:received at|processed at|departure in)) \S.* sorting centre\.?$/;

/**
 * The stage Xinshu Logistics's map gives a row, by its `normalizeStatusWording` wording. The line's
 * own rows (`ARRIVAL`, `SHIPMENT`) share no wording with USPS's copies, so a kind code decides nothing.
 */
export function xsExpressStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(wording.replace(SORTING_CENTRE, '$1'));
}

export const statusMap: CarrierStatusMap = { stage: xsExpressStage, gaps: [] };
