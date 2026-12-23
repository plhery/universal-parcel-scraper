import type { CarrierEvent } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';

// DHL's loading of a vehicle, relayed in English, words a trunk run and a delivery round alike.
const LOADING = normalizeStatusWording('Loaded to movement / tour vehicle');
const AT_DEPOT = normalizeStatusWording('Movement / tour vehicle arrived');
const SORTED_OR_UNLOADED = new Set(['The shipment has been processed in the destination parcel center', 'Unloaded from movement / tour vehicle']
  .map(normalizeStatusWording));
const HOUR = 3_600_000;

/**
 * Reads DHL's relayed loading as out for delivery where the scan before it says it is the round's: the vehicle's arrival at
 * the delivery depot, a round already under way, or the destination parcel centre's sort or an unloading an hour or more
 * before. A trunk run leaves within minutes of either, as a parcel for abroad does, whose export centre in Germany DHL's
 * English calls the destination's too. DHL's own row at the round's second says the parcel is in the delivery vehicle.
 * The scans are given newest first, on the feed's wall clock; returns the scans it changed.
 */
export function readDhlRoundLoading(events: readonly CarrierEvent[]): Set<CarrierEvent> {
  const changed = new Set<CarrierEvent>();
  const clock = (event: CarrierEvent) => Date.parse(`${(event.local_time ?? event.time ?? '').slice(0, 19)}Z`);
  for (const [index, event] of events.entries()) {
    if (event.stage !== 'in_transit' || normalizeStatusWording(event.description ?? '') !== LOADING) continue;
    const before = events.slice(index + 1).find((scan) => clock(scan) !== clock(event));
    if (!before) continue;
    const wording = normalizeStatusWording(before.description ?? '');
    if (before.stage !== 'out_for_delivery' && wording !== AT_DEPOT
      && !(SORTED_OR_UNLOADED.has(wording) && clock(event) - clock(before) >= HOUR)) continue;
    event.stage = 'out_for_delivery';
    changed.add(event);
  }
  return changed;
}
