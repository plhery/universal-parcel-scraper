import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { matchesRereadLocation } from '../../core/catalog/locationIdentity.js';
import { GOFO_REASONS, gofoPlace, gofoUnreasoned, type GofoRegion } from './parser.js';

/**
 * A scan stored with a hub's code or a town in capitals as its location takes the place the adapter now gives and keeps
 * its row. So does a scan stored without the reason the adapter adds to it: a return to the sorting centre (204) in
 * France, a failed delivery (206) in Spain.
 */
export function gofoIdentityPolicy(sourceCarrierId: string, region: GofoRegion): SameInstantIdentityPolicy {
  const reasoned = GOFO_REASONS[region]?.code;
  return {
    sourceCarrierId, storedSources: [sourceCarrierId], requireProviderCode: false,
    matchEachScan: true,
    matches: (incoming, stored) => matchesRereadLocation(incoming, stored, (location) => gofoPlace(location, region))
      || reasoned !== undefined && incoming.providerCode === reasoned && stored.providerCode === reasoned
        && incoming.location.trim() === stored.location.trim()
        && gofoUnreasoned(incoming.description) === gofoUnreasoned(stored.description),
  };
}

export const sameInstantIdentityPolicy = gofoIdentityPolicy('gofo-fr', 'FR');
