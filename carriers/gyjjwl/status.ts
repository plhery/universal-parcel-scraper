import { lqfastStatus } from '../anjiexin56/lqfastStatus.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * Guiyang Jiaji's rows by the wordings in `statuses.json`, else the shared wording rules. Keppon's rows read like a
 * Lanqiao tenant's, a sentence after an optional place in brackets, so Lanqiao's template reader reads them too.
 */
export const { stage: gyjjwlStage, statusMap } = lqfastStatus(statuses.entries);
