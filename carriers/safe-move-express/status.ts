import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** Safe Move Express's scan codes. Only codes seen in replies are mapped; another code falls to the wording rules. */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['INF', 'registered'], // The shipment's details reached the courier. They can come after the parcel did.
  ['IL', 'registered'], // Its label was made.
  ['PF', 'in_transit'], // Arrived at a facility.
  ['PU', 'in_transit'], // Picked up for the final mile, at the facility.
  ['PW', 'in_transit'], // Weighed at the facility.
  ['DF', 'in_transit'], // Left the facility.
  ['IT', 'in_transit'],
  ['WC', 'out_for_delivery'], // With the delivery courier.
  ['POD', 'delivered'],
]);

/** The stage Safe Move Express's codes give a scan code. */
export function safeMoveMappedStage(code: string): Stage | undefined {
  return CODES.get(code.toUpperCase());
}

/** A scan's stage: its code, else the shared wording rules, else nothing. */
export function safeMoveStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = safeMoveMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Every code seen moves the parcel; none is left out on purpose. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? safeMoveMappedStage(code) : undefined),
  gaps: [],
};
