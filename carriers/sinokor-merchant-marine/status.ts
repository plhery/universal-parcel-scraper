import type { Stage } from '../../core/status/index.js';

const RETURN = /^Return \((\d+)\/(\d+)\)$/;

/**
 * A movement's stage, with the movements before it. "Return" is a container brought to a yard or terminal at either
 * end: loaded, before any departure, or empty, after an arrival, which leaves the cargo with the consignee once it is
 * the last of the bill's containers.
 */
export function scanStage(description: string, before: readonly string[]): Stage | undefined {
  if (description === 'Departure' || description === 'Arrival') return 'in_transit';
  const returned = RETURN.exec(description);
  if (!returned) return undefined;
  if (before.includes('Arrival')) return returned[1] === returned[2] ? 'delivered' : undefined;
  return before.includes('Departure') ? undefined : 'accepted';
}
