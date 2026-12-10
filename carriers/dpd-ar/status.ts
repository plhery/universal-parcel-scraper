import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { GUEST_LABEL_GAPS, statusMap as dpd } from '../dpd/status.js';

/**
 * Argentine lookups read the myDPD guest API, so DPD's codes stage their scans and the codes
 * DPD's map leaves unmapped stay so, as do the API's labels for them, which the parcel app copies as an
 * undated headline. The Swiss page's other labels do not apply: Argentine lookups never read that page.
 */
export const statusMap: CarrierStatusMap = {
  stage: dpd.stage,
  gaps: [...dpd.gaps.filter(gap => gap.code !== undefined), ...GUEST_LABEL_GAPS],
};
