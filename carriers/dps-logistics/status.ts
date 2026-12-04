import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The order statuses the tracking page's script labels, by their code.
const CODED: ReadonlyMap<string, { stage: Stage; wording: string }> = new Map(statuses.entries
  .map((entry) => [entry.code, { stage: entry.stage as Stage, wording: entry.wording }]));

/** An order status by its code: its stage and the page's label. */
export const dpsStatus = (code: string): { stage: Stage; wording: string } | undefined => CODED.get(code);

/** Only the order's status codes are mapped; its rows are free text the shared wording rules read. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODED.get(code)?.stage : undefined),
  gaps: [],
};
