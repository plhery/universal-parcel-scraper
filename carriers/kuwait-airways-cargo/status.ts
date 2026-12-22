import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// Each milestone has its Cargo-IMP status code.
const CODED: ReadonlyMap<string, { stage: Stage; wording: string }> = new Map(statuses.entries.map((entry) => [entry.code, { stage: entry.stage as Stage, wording: entry.wording }]));

export const kuwaitStage = (code: string): Stage | undefined => CODED.get(code)?.stage;
export const kuwaitWording = (code: string): string => CODED.get(code)?.wording ?? code;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? kuwaitStage(code.toUpperCase()) : undefined),
  gaps: [],
};
