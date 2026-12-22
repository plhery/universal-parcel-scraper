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

/**
 * Reads the staged scans after the first that starts the way back as that way (`returnLegStage`), in place, of a list
 * newest first. Returns whether the way back started.
 */
export function readReturnLeg<Scan extends { stage?: string }>(newestFirst: readonly Scan[], starts: (scan: Scan) => boolean): boolean {
  let back = false;
  for (let index = newestFirst.length - 1; index >= 0; index--) {
    const scan = newestFirst[index]!;
    if (!back) back = starts(scan);
    else if (scan.stage) scan.stage = returnLegStage(scan.stage as Stage);
  }
  return back;
}
