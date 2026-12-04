import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The state codes the tracking page's script names: 200 delivered and 230 exception, for a waybill and for a row.
const CODED: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

export const chijieCodeStage = (code: string): Stage | undefined => CODED.get(code);

/** The stage Chijie's map gives a row by its state code; other rows take the shared wording rules. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? CODED.get(code) : undefined), gaps: [] };
