import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// The summary statuses the tracking page marks as delivered, whole.
const DELIVERED = /^(?:已签收|entregue|delivered)$/i;

/**
 * Brics56's scans carry only their wording, which the shared rules stage. Its map reads the summary statuses the
 * tracking page marks as delivered.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording): Stage | undefined => (DELIVERED.test(wording.trim()) ? 'delivered' : undefined),
  gaps: [],
};
