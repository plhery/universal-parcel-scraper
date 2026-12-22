import type { Stage } from './index.js';

const RETURN_MOVEMENT: ReadonlySet<Stage> = new Set<Stage>(['accepted', 'in_transit', 'customs', 'out_for_delivery', 'ready_for_pickup']);

/**
 * What a scan's stage says once the parcel is on its way back to its sender: a delivery is the parcel returned, and a
 * movement, a round or a wait at a pickup point, there for the sender, the return under way, an exception, not the
 * parcel still coming to its recipient.
 */
export function returnLegStage(stage: Stage): Stage {
  return stage === 'delivered' ? 'returned' : RETURN_MOVEMENT.has(stage) ? 'exception' : stage;
}
