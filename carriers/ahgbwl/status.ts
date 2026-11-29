import { lqfastStatus } from '../anjiexin56/lqfastStatus.js';
import statuses from './statuses.json' with { type: 'json' };

/** Shunshanfa's rows by the wordings in `statuses.json`, else the shared wording rules. */
export const { stage: shunshanfaStage, statusMap } = lqfastStatus(statuses.entries);
