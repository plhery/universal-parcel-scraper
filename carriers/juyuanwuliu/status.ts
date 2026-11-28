import { lqfastStatus } from '../anjiexin56/lqfastStatus.js';
import statuses from './statuses.json' with { type: 'json' };

/** Juyuan's rows by the wordings in `statuses.json`, else the shared wording rules. */
export const { stage: juyuanStage, statusMap } = lqfastStatus(statuses.entries);
