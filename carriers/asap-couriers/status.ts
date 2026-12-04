import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The reason codes the tracking page's script names, with its Greek label for each.
const CODED: ReadonlyMap<string, { stage: Stage; wording: string }> = new Map(statuses.entries
  .map((entry) => [entry.code, { stage: entry.stage as Stage, wording: entry.wording }]));

/** The script's Greek label for a reason code. */
export const asapReasonText = (code: string): string | undefined => CODED.get(code)?.wording;

/** The stage ASAP Couriers' map gives a reason code. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? CODED.get(code)?.stage : undefined), gaps: [] };
