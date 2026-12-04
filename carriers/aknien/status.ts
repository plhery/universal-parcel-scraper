import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Aknien's own map. No Aknien row has been seen, so it holds no code or wording: the shared wording rules stage the
 * rows they read.
 */
export const AKNIEN_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };
