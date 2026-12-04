import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The tracking page's status table: each code's Lithuanian wording and stage, as statuses.json records them. */
const CODES: ReadonlyMap<string, { wording: string; stage: Stage }> = new Map(statuses.entries
  .map((entry) => [entry.code, { wording: entry.wording, stage: entry.stage as Stage }]));

/** The wording the tracking page shows for a status code, or undefined for a code its table does not list. */
export const samusWording = (code: string): string | undefined => CODES.get(code)?.wording;

/** The stage of a SAMUS status code. */
export const samusCodeStage = (code: string): Stage | undefined => CODES.get(code)?.stage;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? samusCodeStage(code) : undefined),
  gaps: [],
};
