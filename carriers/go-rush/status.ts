import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The statuses Go Rush's tracker shows, in lower case: its script drops a row with any other status. A row
 * without a status but with a reason is shown as Failed.
 */
const STAGES: ReadonlyMap<string, Stage> = new Map([
  ['info received', 'registered'],
  ['at warehouse', 'in_transit'],
  ['in sorting area', 'in_transit'],
  ['custom clearance', 'customs'],
  ['custom clearing', 'customs'],
  ['on hold', 'exception'],
  ['out for delivery', 'out_for_delivery'],
  ['self collect', 'ready_for_pickup'],
  ['failed delivery', 'failed_attempt'],
  ['failed', 'failed_attempt'],
  ['completed', 'delivered'],
  ['return', 'returned'],
  ['cancelled', 'exception'],
  ['disposed', 'exception'],
]);

/** Whether the tracker shows a row with this status. */
export const isGoRushStatus = (status: string) => STAGES.has(status.toLowerCase()) || status.toLowerCase() === 'return to warehouse';

export const statusMap: CarrierStatusMap = {
  codeKey: (code) => code.toLowerCase(),
  stage: (code) => (code ? STAGES.get(code.toLowerCase()) : undefined),
  gaps: [{ code: 'return to warehouse', note: 'The parcel goes back to Go Rush\'s warehouse after a delivery round, '
    + 'which is neither a return to the sender nor a new attempt: it keeps the stage of the scan before it.' }],
};
