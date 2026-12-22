import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// Each section is headed by its Cargo-IMP status code.
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

export const cathayStage = (code: string): Stage | undefined => STAGES.get(code);

export const statusMap: CarrierStatusMap = { stage: (code) => (code ? cathayStage(code.toUpperCase()) : undefined), gaps: [] };
