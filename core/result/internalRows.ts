import type { CarrierEvent } from './index.js';

/**
 * A history without the rows that tell its reader nothing: a charge, paperwork filed inside the carrier, a flag of its
 * system. They name no step, so leaving them out moves no parcel. A history of nothing else keeps them.
 */
export function withoutInternalRows(events: readonly CarrierEvent[], internal: (event: CarrierEvent) => boolean): CarrierEvent[] {
  const told = events.filter((event) => !internal(event));
  return told.length ? told : [...events];
}
