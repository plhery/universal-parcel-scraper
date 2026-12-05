import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * BCTX's own map. No BCTX row has been seen, so it holds no code or wording: the shared wording rules stage the rows
 * they read.
 */
export const BCTX_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };
