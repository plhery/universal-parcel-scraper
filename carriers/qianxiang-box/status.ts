import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const TYPES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** The stage Qianxiang Box's map gives a row by its type, the label its portal colours it by; other rows take the shared wording rules. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? TYPES.get(code) : undefined), gaps: [] };
