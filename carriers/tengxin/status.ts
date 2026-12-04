import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const NAMES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/**
 * TENGXIN's map: a row by its `trackName`, the tracker's label for the step, or an order by its `status`. Other
 * rows take the shared wording rules.
 */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? NAMES.get(code) : undefined), gaps: [] };
