import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** The stage JET's map gives a row by its state code; other rows take the shared wording rules. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? CODES.get(code) : undefined), gaps: [] };
