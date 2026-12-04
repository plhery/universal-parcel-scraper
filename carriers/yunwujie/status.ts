import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const LABELS: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** YUNWUJIE's map: a row by the bracketed label it opens with. Other rows take the shared wording rules. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? LABELS.get(code) : undefined), gaps: [] };
