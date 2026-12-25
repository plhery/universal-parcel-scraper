/**
 * The scans Pitney Bowes's platform writes without a place when its UK hub
 * processes a parcel for Interpost, each at the instant of the hub's
 * processing scan: its own "In Transit" and Interpost's processing on UTC, an
 * hour before the hub's scan in British summer time, and Interpost's hand-over
 * to the postal company on a fixed UTC+2, two hours after Interpost's
 * processing in winter as in summer. Central European time put the hand-over
 * an hour after the hub's scan in winter.
 */
const PLATFORM_CLOCKS: ReadonlyMap<string, string> = new Map([
  ['in transit', 'UTC'],
  ['item processed at interpost', 'UTC'],
  ['interpost handed item over to postal company', 'Etc/GMT-2'],
]);

/** The clock of a scan the platform writes without a place, by its wording. */
export function pitneyBowesPlatformClock(wording: string): string | undefined {
  return PLATFORM_CLOCKS.get(wording.trim().toLowerCase());
}
