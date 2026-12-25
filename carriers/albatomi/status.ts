import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** Albatomi's page lists no status codes. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };
