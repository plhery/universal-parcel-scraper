import { lqfastStatus } from '../anjiexin56/lqfastStatus.js';
import statuses from './statuses.json' with { type: 'json' };

/** Haokang's rows by the wordings in `statuses.json`, else the shared wording rules. */
export const { stage: haokangStage, statusMap } = lqfastStatus(statuses.entries);
