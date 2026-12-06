import { countryTimeZone } from '../../core/time/index.js';

/** A partner's depot, as a scan names it: "Example Town - PT (depot 0001)". */
export const CHRONOPOST_DEPOT = / - ([A-Z]{2}) \(depot \d{1,6}\)/;

/**
 * The clock of a partner depot's scan: Chronopost gives it at the depot's wall clock, so the
 * depot's country dates it. Undefined without a depot, or in a country of several clocks.
 */
export function chronopostDepotZone(place: string): string | undefined {
  return countryTimeZone(CHRONOPOST_DEPOT.exec(place)?.[1]) ?? undefined;
}

// What a relay appends to a scan's place: the kind of pickup point with its name and address, or the scan's comment.
const APPENDED = /\s+(?:Point de (?:proximité|retrait)|Commentaire)\s*:.*$/s;

/** A scan's place as a provider relays it, without the pickup point or comment appended to it. */
export function chronopostRelayedPlace(place: string): string {
  return place.replace(APPENDED, '');
}
