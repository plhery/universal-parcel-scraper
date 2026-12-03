import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** Crane's milestone codes, as its statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** The stage of one of Crane's milestone codes, or undefined for a code the map does not know. */
export const craneMilestoneStage = (code: string): Stage | undefined => CODES.get(code.trim().toUpperCase());

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? craneMilestoneStage(code) : undefined),
  gaps: [],
};
