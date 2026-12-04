import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Femtoo's tracker gives its statuses and rows as text with no code, and none has been seen, so the shared wording
 * rules stage them all.
 */
export const statusMap: CarrierStatusMap = {
  stage: () => undefined,
  gaps: [],
};
