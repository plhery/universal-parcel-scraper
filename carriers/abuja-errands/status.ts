import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * AbujaErrands' delivery statuses, the codes its tracking page's script colours: a dispatch is booked, a rider takes
 * it and fetches the item from the sender, then brings it to the recipient.
 */
const STAGES: ReadonlyMap<string, Stage> = new Map([
  ['pending', 'registered'], // Booked; the page shows Pending for a reply without a status.
  ['rider_accepted', 'registered'], // A rider took the job; the item is still with the sender.
  ['arrived_at_pickup', 'registered'], // The rider is at the sender's.
  ['picked_up', 'accepted'],
  ['in_transit', 'in_transit'],
  ['out_for_delivery', 'out_for_delivery'],
  ['delivered', 'delivered'],
  ['delivery_failed', 'failed_attempt'],
  ['cancelled', 'exception'],
]);

/** The stage of a status code, `in_transit` or `In Transit` alike. */
export function abujaErrandsStage(code: string | null): Stage | undefined {
  return code ? STAGES.get(code.trim().toLowerCase().replace(/[\s-]+/g, '_')) : undefined;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => abujaErrandsStage(code),
  gaps: [{ wording: normalizeStatusWording('Tracking number not found.'), note: "Not a status: the tracker's answer for a number it does not hold." }],
};
