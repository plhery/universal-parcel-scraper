import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The order page gives one status code for the order, with a wording that varies by attempt and
 * merchant. The codes recorded in `statuses.json` carry one stage whatever the wording, so the map
 * reads the code alone.
 */
const CODED: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

export const doorDashCodeStage = (code: string): Stage | undefined => CODED.get(code);

/** Whether an order's status has it on its way back to the store. */
export const doorDashGoesBack = (code: string): boolean => code === 'return_initiated_order' || code === 'returning_to_store_order';

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODED.get(code) : undefined),
  gaps: [
    { code: 'unspecified_order', note: 'The order page\'s status before DoorDash sets one; it moves nothing.' },
    { code: 'unrecognized', note: 'The client\'s value for a status code it does not know; it moves nothing.' },
  ],
};
