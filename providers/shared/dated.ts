/** Dates in a provider's rows that stand for none. */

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
