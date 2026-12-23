import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Zajel's status codes, as its results page keys its icons on them. The tracking service gives
 * them as codes; the booking service's scans give them as words ("Inscan At Hub"), which the page
 * turns into the same codes. "accept" is the timeline's code for its "Out For Delivery" step.
 * "rto" is a return to the sender begun, on its way until one of the two codes after it.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['pickup_awaited', 'registered'], // "Yet to receive": booked, the parcel not handed over yet.
  ['pickup_scheduled', 'registered'],
  ['pickup_completed', 'accepted'], // "Shipment Received".
  ['inscan_at_hub', 'in_transit'], // "Reached at Zajel Sorting Hub", or the delivery hub.
  ['reached_at_hub', 'in_transit'], // "Reached at Zajel Delivery Hub".
  ['accept', 'out_for_delivery'],
  ['out_for_delivery', 'out_for_delivery'],
  ['delivered', 'delivered'],
  ['rto', 'exception'],
  ['rto_delivered', 'returned'],
  ['returned_successfully', 'returned'],
]);

/** A status in the form the page keys it on: lower case, words joined by underscores. */
export function zajelCode(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/** The stage a Zajel status code gives, if the map knows it. */
export function zajelMappedStage(code: string): Stage | undefined {
  return CODES.get(zajelCode(code));
}

/** A scan's stage: its code by the map, else its words by the shared rules, else nothing. */
export function zajelStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = code ? zajelMappedStage(code) : undefined;
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about one scan, by its code. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? zajelMappedStage(code) : undefined),
  gaps: [],
};
