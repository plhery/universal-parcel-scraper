import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// S7 Cargo words each stage in Russian without a code; the shared wording classifier reads them.
export const statusMap: CarrierStatusMap = {
  stage: () => undefined,
  gaps: [],
};
