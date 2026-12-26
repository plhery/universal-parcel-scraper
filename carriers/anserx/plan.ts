import type { CarrierEvent } from '../../core/result/index.js';

/** A hundredth of a day. */
const STEP_MS = 864_000;
const at = (event: CarrierEvent): number => Date.parse(event.time ?? '');

/**
 * The rows AnserX's tracker computed for a BTY parcel: each stands a whole number of hundredths of a day after the row
 * before it, to the second, from the airline to the delivery, on every parcel whatever its country. A scan's clock does
 * that once in 864 rows. Two clocks on the full minute prove nothing, nor does the order or its receipt.
 */
export function computedRows<T extends CarrierEvent>(rows: readonly T[]): T[] {
  const timed = rows.filter((event) => Number.isFinite(at(event))).sort((a, b) => at(a) - at(b));
  return timed.filter((event, index) => {
    const before = timed[index - 1];
    if (!before || event.stage === 'registered' || event.stage === 'accepted') return false;
    const gap = at(event) - at(before);
    return gap > 0 && gap % STEP_MS === 0 && (at(event) % 60_000 !== 0 || at(before) % 60_000 !== 0);
  });
}

/** The tracker's own rows from the first computed one on: one entered by hand between them follows a computed one. */
export function plannedRows<T extends CarrierEvent>(own: readonly T[]): ReadonlySet<T> {
  const first = computedRows(own)[0];
  return new Set(first ? own.filter((event) => at(event) >= at(first)) : []);
}
