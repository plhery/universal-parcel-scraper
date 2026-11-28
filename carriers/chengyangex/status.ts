/**
 * Chengyang Express's rows carry no code: each is a sentence under a broad heading (订单处理, 在途, 清关),
 * and `statuses.json` lists the sentences, read through the wording-table reader the Lanqiao tenants use.
 * An entry marked `unmapped` is a notice the map leaves without a stage on purpose. A sentence no entry
 * reads goes through the shared wording rules.
 */
import { lqfastStatus } from '../anjiexin56/lqfastStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const { stage: chengyangexStage, statusMap } = lqfastStatus(statuses.entries);
