import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesDroppedLocation } from '../../core/catalog/locationIdentity.js';

/** A place of one letter, as FAR's page shows "【H】" for the China leg of newer parcels: it names no place. */
export function isFarPlaceholder(place: string): boolean {
  return /^[A-Za-z]$/.test(place.trim());
}

const wording = (scan: SameInstantScan) => scan.description.replace(/\s+/g, ' ').trim().toLowerCase();

/** One scan read twice, as for any carrier with local clocks: the same wording and place, and codes that agree. */
function sameScan(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return wording(incoming) !== '' && wording(incoming) === wording(stored)
    && incoming.location.trim() === stored.location.trim()
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

// A scan stored at such a place keeps its row.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'far-international', storedSources: ['far-international'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => sameScan(incoming, stored) || matchesDroppedLocation(incoming, stored, isFarPlaceholder),
};
