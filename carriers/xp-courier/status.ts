import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The status codes the tracking page's script names, with its Greek wording for each.
const CODED: ReadonlyMap<string, { stage: Stage; wording: string }> = new Map(statuses.entries
  .map((entry) => [entry.code, { stage: entry.stage as Stage, wording: entry.wording }]));

/** The page's Greek wording for a status code. */
export const xpStatusText = (code: string): string | undefined => CODED.get(code)?.wording;

/** The stage XP Courier's map gives a status code. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? CODED.get(code)?.stage : undefined), gaps: [] };
