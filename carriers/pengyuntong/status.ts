import { lqfastStatus } from '../anjiexin56/lqfastStatus.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * Pengyuntong's rows by the wordings in `statuses.json`, else the shared wording rules. Its rows are short
 * sentences after an optional place, which Lanqiao's template reader reads as it does a tenant's.
 */
export const { stage: pengyuntongStage, statusMap } = lqfastStatus(statuses.entries);
