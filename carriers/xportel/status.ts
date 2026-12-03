import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The milestone codes of Xportel's timeline, which the tracking page's script names. Each milestone holds the
 * delivering carrier's checkpoints that belong to it.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['BOOKED', 'registered'],
  ['INFO RECEIVED', 'registered'],
  ['PICKED_UP', 'accepted'],
  ['IN_TRANSIT', 'in_transit'],
  ['DELIVERED', 'delivered'],
  // Returned to the seller, delivered back.
  ['RTO_DELIVERED', 'returned'],
  ['EXCEPTION', 'exception'],
  ['LOST', 'exception'],
  ['CANCELLED', 'exception'],
]);

/** The stage the map gives a milestone code. */
export function xportelMappedStage(code: string): Stage | undefined {
  return CODES.get(code);
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? xportelMappedStage(code) : undefined),
  gaps: [],
};
