import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// Each milestone has its Cargo-IMP status code; the wording is the tracker's.
const STAGES: ReadonlyMap<string, Stage | null> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage | null]));

export const etihadStage = (code: string): Stage | undefined => STAGES.get(code) ?? undefined;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? etihadStage(code.toUpperCase()) : undefined),
  gaps: statuses.entries.filter((entry) => entry.stage === null).map((entry) => ({ code: entry.code, note: entry.note ?? '' })),
};
