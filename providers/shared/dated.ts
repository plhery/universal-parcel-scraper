/**
 * Which scans of a provider's answer are dated: by an instant, or by the day alone where the answer's carrier gives its
 * scans no clock by design (`tracking.dateOnlyScans`), as Loggi does: no copy of them has more. A wall clock in no known
 * zone is no date here, and neither is a date that stands for none.
 */
import type { CarrierId } from '../../generated/catalog.js';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function datedScans(result: CarrierResult): CarrierEvent[] {
  const carrier = typeof result.discovered_carrier === 'string' ? result.discovered_carrier : '';
  const byDay = Object.hasOwn(CARRIER_DEFINITIONS, carrier) && CARRIER_DEFINITIONS[carrier as CarrierId].tracking.dateOnlyScans === true;
  return (result.events ?? []).filter((event) => event.time || (byDay && typeof event.local_time === 'string' && DAY.test(event.local_time)));
}

// DPD's networks, not DPDEX, another carrier.
const DPD = /^dpd(?!ex\b)/i;
const NEW_YEAR = /^\d{4}-01-01T00:00:0\d(?:\.0+)?$/;

/**
 * Whether a DPD row's wall clock stands for no date: 1 January at 00:00. DPD dates the steps of its progress bar by
 * their day, or not at all, and ParcelsApp and Track123 write the first day of the current year for a step without one,
 * Track123 with the step's place in the bar as its second. In January such a step lies among the parcel's scans or
 * after them all. `carrier` is DPD's name or code at the provider.
 */
export function undatedDpdStep(carrier: unknown, wall: string | null): boolean {
  return typeof carrier === 'string' && DPD.test(carrier.trim()) && wall !== null && NEW_YEAR.test(wall);
}
