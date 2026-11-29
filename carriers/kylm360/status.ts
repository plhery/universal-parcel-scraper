/**
 * Kuaiyun Lianmeng's rows carry no code: each is a sentence that leads with a member's station, and
 * `statuses.json` lists the sentences with `…` for the station or hub, read through the wording-table reader
 * the Lanqiao tenants use. A sentence no entry reads goes through the shared wording rules.
 */
import { lqfastStatus } from '../anjiexin56/lqfastStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const { stage: kylm360Stage, statusMap } = lqfastStatus(statuses.entries);
