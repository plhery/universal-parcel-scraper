import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * A delivery job's status and journey wordings, in `normalizeStatusWording` form, as the tracking page shows them
 * without a language chosen. The first four are the old portal's statuses Palletways' FAQ lists and "job complete"
 * its old badge for a finished job; the others are the journey the page shows now. Another wording falls to the
 * wording rules.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  ['at collection depot', 'accepted'],
  ['at hub', 'in_transit'],
  ['at delivery depot', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
  ['job complete', 'delivered'],
  // A third-party job's booking, asked of the collecting depot and taken on by it, more than once when it is moved.
  ['collection requested', 'registered'],
  ['collection accepted', 'registered'],
  // The collecting driver at the sender's, before the pallet is collected.
  ['driver arrived to collect', 'registered'],
  ['collected', 'accepted'],
  ['at the collection depot', 'accepted'],
  ['arrived at the hub', 'in_transit'],
  ['left the hub', 'in_transit'],
  ['arrived at the delivering depot', 'in_transit'],
  ['at the delivering depot', 'in_transit'],
  // The delivering depot's booking of the delivery, still at the depot.
  ['delivery booked in', 'in_transit'],
  // The delivering driver at the recipient's, before the delivery.
  ['driver arrived', 'out_for_delivery'],
  ['delivered', 'delivered'],
  ['delivered with remarks', 'delivered'],
]);

/** The stage Palletways' map gives a delivery job's wording. */
export function palletwaysMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(normalizeStatusWording(wording));
}

/** A delivery job's stage: its wording in the map, else the shared wording rules, else nothing. */
export function palletwaysStage(wording: string): ClassifiedWording | null {
  const mapped = palletwaysMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => WORDINGS.get(wording),
  gaps: [],
};
