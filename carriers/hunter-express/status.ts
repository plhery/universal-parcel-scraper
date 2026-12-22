import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Hunter Express's scan and status wordings, which come without codes. Only
 * wordings seen on the tracker are mapped; another falls to the shared
 * wording rules.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  [normalizeStatusWording('Pickup Completed'), 'accepted'],
  [normalizeStatusWording('Depot In'), 'in_transit'],
  // Kept at the depot for the next run, as a parcel that arrives after the day's run is.
  [normalizeStatusWording('Held For Processing'), 'in_transit'],
  [normalizeStatusWording('On Delivery'), 'out_for_delivery'],
  // The status above the history once the van has left the depot.
  [normalizeStatusWording('OnDelivery, Left Depot'), 'out_for_delivery'],
  // The driver at the address.
  [normalizeStatusWording('At Location'), 'out_for_delivery'],
  // Nobody to take the parcel: the driver left a card.
  [normalizeStatusWording('Card Left'), 'failed_attempt'],
  [normalizeStatusWording('Delivered'), 'delivered'],
]);

/** The stage Hunter Express's map gives a wording in `normalizeStatusWording` form, without a delivery note in brackets. */
export function hunterExpressMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(wording.replace(/ \(.*\)$/, ''));
}

// The recipient's requests after a card was left, and the redelivery booked for them: they move nothing.
const GAPS = [
  { wording: normalizeStatusWording('Redelivery Requested'), note: 'The recipient asking for another delivery after a card was left: it moves nothing, so the parcel keeps the stage of the scan before it.' },
  { wording: normalizeStatusWording('Redelivery Arranged'), note: 'Another delivery booked after a card was left, before the next run: it moves nothing, so the parcel keeps the stage of the scan before it.' },
];
const GAP_WORDINGS = new Set(GAPS.map((gap) => gap.wording));

/** A scan's stage: the map, else the shared wording rules, else nothing; a wording that moves nothing has none. */
export function hunterExpressStage(wording: string): ClassifiedWording | null {
  const normalized = normalizeStatusWording(wording);
  const mapped = hunterExpressMappedStage(normalized);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (GAP_WORDINGS.has(normalized)) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Every wording seen is mapped, but the redelivery notices that move nothing. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => hunterExpressMappedStage(wording),
  gaps: GAPS,
};
