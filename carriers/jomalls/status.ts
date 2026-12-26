import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { ESTIMATE, sfcMappedStage, statusMap as sfc } from '../sfc/status.js';

/**
 * Jomalls' own rows, in `normalizeStatusWording` form: as its tracker words them, then as a provider's copy of them
 * does. The rows of the line it hands a parcel to are SFC's and take SFC's map.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  // The shop's order, before the parcel reaches the sorting centre in Guangzhou.
  ['已预报', 'registered'],
  ['order created successfully，parcel data received', 'registered'],
  // The sorting centre takes the parcel in and weighs it: its first physical scan.
  ['分拣中心已入库', 'accepted'],
  ['arrived at jomalls export center，the weighing district of warehouse', 'accepted'],
  ['包裹离开分拣中心', 'in_transit'],
  ['departed from export center.', 'in_transit'],
]);

/** The flight's departure or arrival written before it: no scan. */
export const isEstimate = (wording: string) => ESTIMATE.test(wording);

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : WORDINGS.get(wording) ?? sfcMappedStage(wording)),
  gaps: sfc.gaps,
};
