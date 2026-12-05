import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** Miles Express's statuses come as wordings only: the shared wording rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };
