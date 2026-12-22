import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesDroppedLocation, matchesRereadLocation } from '../../core/catalog/locationIdentity.js';

/** Countries the feed names otherwise than the standard Lithuanian list does, with their code and English name. */
export const FEED_COUNTRIES: ReadonlyMap<string, { readonly code: string; readonly name: string }> = new Map([
  ['Didžioji Britanija', { code: 'GB', name: 'United Kingdom' }],
  ['Jungtinės Amerikos Valstijos', { code: 'US', name: 'United States' }],
]);

/** The self-service site that creates labels, in Lithuanian or as the English feed words it: it is not a place. */
export function isSelfService(place: string): boolean {
  return /^(?:savitarna|self-service)$/i.test(place.trim());
}

const wording = (scan: SameInstantScan) => scan.description.replace(/\s+/g, ' ').trim().toLowerCase();

/** One scan read twice, as for any carrier with local clocks: the same wording and place, and codes that agree. */
function sameScan(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return wording(incoming) !== '' && wording(incoming) === wording(stored)
    && incoming.location.trim() === stored.location.trim()
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

// Scans stored at the self-service site, or at a country named in Lithuanian, keep their row.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'lietuvos-pastas', storedSources: ['lietuvos-pastas'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => sameScan(incoming, stored) || matchesDroppedLocation(incoming, stored, isSelfService)
    || matchesRereadLocation(incoming, stored, (place) => FEED_COUNTRIES.get(place)?.name ?? place),
};
