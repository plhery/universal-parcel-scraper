import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** The wording of the history rows of Total Transportation's XML trace. The rows carry no code. */
const STAGES: ReadonlyMap<string, Stage> = new Map([
  // The shipper asked for a pickup; the freight is not collected yet.
  ['pickup request received', 'registered'],
  ['picked up', 'accepted'],
  ['out for delivery', 'out_for_delivery'],
  ['delivered', 'delivered'],
]);

/** Rows that keep the stage of the row before them. */
const GAPS = [
  { wording: 'en-route', note: 'Listed after "Out For Delivery" with the terminal as its remark, minutes before the delivery: the truck is on its way, which can be a delivery run or a line haul.' },
  { wording: 'appointment required for delivery', note: 'A notice that the consignee needs a delivery appointment, at the delivering terminal, listed before any movement.' },
] as const;
const GAP_WORDINGS: ReadonlySet<string> = new Set(GAPS.map((gap) => gap.wording));

/** The stage the map gives a row's whole wording, if it knows it. */
export function totalTransportationMappedStage(wording: string): Stage | undefined {
  return STAGES.get(normalizeStatusWording(wording));
}

/**
 * A row's stage from the map, else from the shared wording rules. A row the map leaves without a
 * stage on purpose keeps none, and wording neither knows stays without one for review.
 */
export function totalTransportationStage(wording: string): ClassifiedWording | null {
  const mapped = totalTransportationMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (GAP_WORDINGS.has(normalizeStatusWording(wording))) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => totalTransportationMappedStage(wording),
  gaps: GAPS,
  wholeWording: true,
};
