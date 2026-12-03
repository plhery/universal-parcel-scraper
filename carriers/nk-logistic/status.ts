import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The status codes the tracking page shows, with their stages, as statuses.json records them. The page
 * leaves every other code out of the history it shows.
 */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** Whether the tracking page shows a status with this code. */
export const isShownNkCode = (code: string): boolean => CODES.has(code);

/** The stage of one of NK Logistic's status codes. */
export const nkCodeStage = (code: string): Stage | undefined => CODES.get(code);

/** NK Logistic stages a status by its code; the wording beside it is the carrier's free text. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: [],
};
