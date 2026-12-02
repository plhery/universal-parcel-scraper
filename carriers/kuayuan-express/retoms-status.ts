import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The shipment statuses the re-toms order system lists in every reply's `data.status`, which its scans carry as
 * codes too: AF already online, ND in transit, CC delivered, CF failed to deliver, UE returned. ND holds the
 * line's scans in the line's words, which may be delivery attempts, so it is read by its wording. A tenant
 * with codes of its own keeps a map of its own.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['AF', 'in_transit'],
  ['CC', 'delivered'],
  ['CF', 'failed_attempt'],
  ['UE', 'returned'],
]);

/** The stage the platform's list gives a scan's code. */
export function retomsMappedStage(code: string | null): Stage | undefined {
  return code ? CODES.get(code.toUpperCase()) : undefined;
}

/** A scan's stage: its code, else the shared wording rules, else nothing. */
export function retomsStage(code: string | null, wording: string): ClassifiedWording | null {
  const mapped = retomsMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Every code the platform lists is mapped but ND, whose scans are the line's own words. */
export const retomsStatusMap: CarrierStatusMap = {
  stage: (code) => retomsMappedStage(code),
  gaps: [],
};
