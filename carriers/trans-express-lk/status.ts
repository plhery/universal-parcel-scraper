import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The order states Trans Express's tracker app names; the shared wording rules misread several. "HO" is its head
 * office, whose clearance hold is no customs, and which returns pass through before the client, the shop.
 * "Returned to Branch" is a rider's parcel back at the branch that delivers it. The app's "Purchased by Tranex" is
 * left out: it does not say what happened to the parcel.
 */
const STATES: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['processing', 'registered'],
  ['collected from warehouse', 'accepted'],
  ['collected and dispatched', 'in_transit'],
  ['collected at sorting center', 'in_transit'],
  ['received at destination', 'in_transit'],
  ['different destination', 'in_transit'],
  ['received by ho invalid dest', 'in_transit'],
  ['return to ho invalid dest', 'in_transit'],
  ['ho clearance hold', 'in_transit'],
  ['re assign', 'in_transit'],
  ['re delivery', 'in_transit'],
  ['returned to branch', 'in_transit'],
  ['return to branch failed', 'in_transit'],
  ['return to branch rescheduled', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
  ['rescheduled', 'failed_attempt'],
  ['failed to deliver', 'failed_attempt'],
  ['delivered', 'delivered'],
  ['partially delivered', 'delivered'],
  ['returned to ho', 'exception'],
  ['received at ho', 'exception'],
  ['received at ho returned', 'exception'],
  ['received at ho return item', 'exception'],
  ['returned to client', 'returned'],
  ['received by client', 'returned'],
  ['canceled', 'exception'],
]);

/** A state as the tracker compares it, whether it comes as words or as RECEIVED_AT_HO. */
export function transExpressState(wording: string): string {
  return normalizeStatusWording(wording.replace(/[\s_-]+/g, ' '));
}

const WAY_BACK: ReadonlySet<string> = new Set(['returned to ho', 'received at ho', 'received at ho returned', 'received at ho return item']);

/** Whether a state is of a parcel on its way back to the client, at the head office or going there. */
export const transExpressWayBack = (wording: string): boolean => WAY_BACK.has(transExpressState(wording));

/** The replies carry wording without codes. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : STATES.get(transExpressState(wording))),
  gaps: [],
};
