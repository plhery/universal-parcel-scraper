import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The row codes the tracker's own status list names for the company.
const CODED: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** The codes whose rows give a planned time, worded 预计… ("expected"), rather than a scan. */
export const ESTIMATE_CODES: ReadonlySet<string> = new Set(statuses.entries.filter((entry) => entry.wording.startsWith('预计')).map((entry) => entry.code));

/** A row's stage by its code; rows with another code are staged by their wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODED.get(code) : undefined),
  gaps: [],
};
