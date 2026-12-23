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

const RETURNING: ReadonlySet<string> = new Set(['PARCEL_PREPARED_TO_RETURN', 'PARCEL_SEND_TO_SENDER', 'PARCEL_IN_LOCKER_RETURN',
  'PARCEL_RETURN_BRANCH_BB', 'PARCEL_RETURN_BRANCH_OR']);

/** Whether a status code is the parcel's way back to the sender. */
export const isNkReturning = (code: string): boolean => RETURNING.has(code);

/** NK Logistic stages a status by its code; the wording beside it is the carrier's free text. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: [],
};
