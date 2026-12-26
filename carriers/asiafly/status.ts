import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Asiafly's scan codes. The site publishes no list, so a code that is not here falls to the shared wording rules.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  // "Shipment arrived at facility.", the first scan, while the order's own state is 收货: Asiafly has the parcel.
  ['RTV', 'accepted'],
  // "Departed Facility in Shanghai.", the parcel leaving that facility the day after.
  ['PIC', 'in_transit'],
]);

/** The stage Asiafly's map gives a scan's code. */
export function asiaflyMappedStage(code: string | null): Stage | undefined {
  return code ? CODES.get(code) : undefined;
}

/** A scan's stage: its code, else the shared wording rules, else nothing. */
export function asiaflyStage(code: string | null, wording: string): ClassifiedWording | null {
  const mapped = asiaflyMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = { stage: (code) => asiaflyMappedStage(code), gaps: [] };
