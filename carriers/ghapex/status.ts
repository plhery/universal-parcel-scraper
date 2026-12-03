import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The order statuses the tracking page knows, in lower case as it compares them, by the step it shows for each.
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** The stage of an order's status, compared in lower case as the page does. */
export const ghapexStage = (status: string): Stage | undefined => STAGES.get(status.toLowerCase());

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => ghapexStage(code ?? wording ?? ''),
  gaps: [],
};
