import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The tracker's milestones, by the reply's field name, with the stage statuses.json gives each. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** The stage of an SST Express milestone, by the reply's field name. */
export const negeMilestoneStage = (code: string): Stage | undefined => CODES.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: [],
};
