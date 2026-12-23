import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesDroppedLocation, matchesLocationEnrichment, matchesRereadLocation } from '../../core/catalog/locationIdentity.js';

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

const parts = (place: string) => place.split(',').map((part) => part.trim());

/**
 * A scan at an Estonian locker, once read as a street address: stored without a place, or at the delivery with the
 * street that the locker's name, town and postcode now leave out.
 */
function atEstonianLocker(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return /pakiautomaat/i.test(incoming.location) && (matchesLocationEnrichment(incoming, stored)
    || matchesRereadLocation(incoming, stored, (place) => (parts(incoming.location).every((part) => parts(place).includes(part)) ? incoming.location : place)));
}

// Scans stored at the self-service site, at a country named in Lithuanian or without an Estonian locker's place keep their row.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'lietuvos-pastas', storedSources: ['lietuvos-pastas'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => sameScan(incoming, stored) || matchesDroppedLocation(incoming, stored, isSelfService)
    || matchesRereadLocation(incoming, stored, (place) => FEED_COUNTRIES.get(place)?.name ?? place) || atEstonianLocker(incoming, stored),
};
