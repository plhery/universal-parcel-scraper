import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** JAS-FBG's statuses are Polish words without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };
