import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// Each event has its Cargo-IMP status code.
const STAGES: ReadonlyMap<string, Stage | null> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage | null]));

export const saudiaStage = (code: string): Stage | undefined => STAGES.get(code) ?? undefined;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? saudiaStage(code.toUpperCase()) : undefined),
  gaps: statuses.entries.filter((entry) => entry.stage === null).map((entry) => ({ code: entry.code, note: entry.note ?? '' })),
};
