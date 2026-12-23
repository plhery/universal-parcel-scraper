import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The activities Viet An Express's tracking page shows, its own and the destination courier's it
 * relays, which carry no code. Only activities seen on the tracker are mapped; another falls to
 * the shared wording rules.
 */
const ACTIVITIES: ReadonlyMap<string, Stage> = new Map([
  // Viet An's own rows.
  ['label created', 'registered'],
  ['package received', 'accepted'],
  ['shipment picked up', 'accepted'],
  ['shipment checked into warehouse', 'in_transit'],
  ['processed at warehouse', 'in_transit'],
  ['processed in warehouse', 'in_transit'],
  ['transit', 'in_transit'],
  ['origin customs processing', 'customs'],
  ['custom update', 'customs'],
  ['customs clearance progress', 'customs'],
  ['departed', 'in_transit'],
  ['arrived airport', 'in_transit'],
  ['waiting for next schedule flight', 'in_transit'],
  ['arrived destination airport', 'in_transit'],
  ['manifest update', 'in_transit'],
  ['manifest submited', 'in_transit'],
  ['manifest submitted', 'in_transit'],
  ['customs update', 'customs'],
  ['customs status updated', 'customs'],
  ['information submitted to local courier', 'in_transit'],
  // The destination courier's rows.
  ['booking arranged', 'registered'],
  ['documentation prepared', 'registered'],
  ['arrived at hub', 'in_transit'],
  ['in transit to destination', 'in_transit'],
  ['sorted to chute', 'in_transit'],
  ['in transit', 'in_transit'],
  ['received into depot', 'in_transit'],
  ['on for delivery', 'out_for_delivery'],
  ['out for delivery', 'out_for_delivery'],
  ['delivered', 'delivered'],
  ['freight delivered', 'delivered'],
]);

const key = (wording: string) => wording.toLocaleLowerCase('en-US').replace(/\s+/g, ' ').trim();

/** The stage the map gives an activity, if it knows it. */
export function vietAnMappedStage(wording: string): Stage | undefined {
  return ACTIVITIES.get(key(wording));
}

/** An activity's stage: the map, else the shared wording rules, else nothing. */
export function vietAnStage(wording: string): ClassifiedWording | null {
  const mapped = vietAnMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about one activity, by its wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : vietAnMappedStage(wording)),
  gaps: [],
};
