import type { ClassifiedWording, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The titles of the scans on PalletOnline's order page, and the steps of its progress rail
 * (Booked, Collected, In transit, Out for delivery, Delivered), which share some of the wording.
 * Neither carries a code.
 */
const STAGES: ReadonlyMap<string, Stage> = new Map([
  // The rail's first step: the order is booked, before a collection.
  ['booked', 'registered'],
  // The depot has confirmed the collection; the pallet is not collected yet.
  ['collection scheduled', 'registered'],
  ['collected', 'accepted'],
  ['collected & scanned', 'accepted'],
  // A check at the collecting depot after the pallet is scanned in.
  ['quality control', 'in_transit'],
  ['in transit', 'in_transit'],
  ['moving to hub', 'in_transit'],
  ['hub process', 'in_transit'],
  ['arrived at delivery depot', 'in_transit'],
  // Scanned onto the delivery vehicle, which has not left the depot yet.
  ['ready for delivery', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
  // The driver is at the delivery address, before the delivery is completed.
  ['onsite for delivery', 'out_for_delivery'],
  ['delivery complete', 'delivered'],
  ['delivered', 'delivered'],
]);

/** The stage the map gives a scan's or a rail step's whole wording, if it knows it. */
export function palletOnlineMappedStage(wording: string): Stage | undefined {
  return STAGES.get(normalizeStatusWording(wording));
}

/** A scan's stage from the map. Wording the map does not know stays without one for review. */
export function palletOnlineStage(wording: string): ClassifiedWording | null {
  const mapped = palletOnlineMappedStage(wording);
  return mapped ? { stage: mapped, source: 'carrier_map' } : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => palletOnlineMappedStage(wording),
  gaps: [],
  wholeWording: true,
};
