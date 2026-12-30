import type { CarrierEvent } from '../../core/result/index.js';
import { classifyWording } from '../../core/status/index.js';

// The clearance agent's receipt and the import release in 4PX's sentences, which the lines on its feed's words repeat.
const AGENT_RECEIPT = /^customs clearance agent received the shipment in desti?nation country\.?$/i;
const IMPORT_RELEASE = /^released from customs: customs cleared\.?$/i;
/** A step at customs, by its stage, or by its words where no map lists its code and it has none. */
const atCustoms = (scan: CarrierEvent): boolean =>
  (scan.stage ?? classifyWording(scan.description ?? '', 'pending').stage) === 'customs';
const worded = (pattern: RegExp) => (scan: CarrierEvent): boolean => pattern.test((scan.description ?? '').trim());

/**
 * Reads the clearance agent's receipt as transit, in place, in a list newest first, where the last customs step before
 * it is the import release. Customs clears most parcels from their data, before or soon after the landing, and the agent
 * takes the parcel over from the airline hours later: it is not back in customs. Without a release before it, the
 * parcel is still to be cleared; a check by customs after the release holds it again.
 */
export function readAgentAfterRelease(
  scans: readonly CarrierEvent[], receipt = worded(AGENT_RECEIPT), release = worded(IMPORT_RELEASE),
): void {
  scans.forEach((scan, index) => {
    if (scan.stage !== 'customs' || !receipt(scan)) return;
    const before = scans.slice(index + 1).find((older) => release(older) || (atCustoms(older) && !receipt(older)));
    if (before && release(before)) Object.assign(scan, { stage: 'in_transit', stage_source: 'carrier_map' });
  });
}
