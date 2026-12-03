import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The statuses the tracker shows customers, by the code its rows carry, with the label it shows for each.
const CODED: ReadonlyMap<string, { stage?: Stage; wording: string; note: string }> = new Map(statuses.entries
  .map((entry) => [entry.code, { stage: 'stage' in entry ? entry.stage as Stage : undefined, wording: entry.wording, note: entry.note }]));

/** Whether the tracker shows a status to customers: it leaves out every other code. */
export const carryFlapShows = (code: string): boolean => CODED.has(code);
export const carryFlapStage = (code: string): Stage | undefined => CODED.get(code)?.stage;
export const carryFlapLabel = (code: string): string | undefined => CODED.get(code)?.wording;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODED.get(code)?.stage : undefined),
  gaps: [...CODED].filter(([, entry]) => !entry.stage).map(([code, entry]) => ({ code, note: entry.note })),
};
