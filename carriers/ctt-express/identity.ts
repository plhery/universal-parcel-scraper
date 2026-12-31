import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { cttExpressUnreasoned } from './parser.js';

// A delivery incident stored without its reason, or before CTT Express gave another one, reads the same incident with it.
// A scan in a town takes over the row stored without a place.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'ctt-express', storedSources: ['ctt-express'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => incoming.description !== '' && incoming.providerCode === stored.providerCode
    && (incoming.location.trim() === stored.location.trim() || !stored.location.trim())
    && cttExpressUnreasoned(incoming.description) === cttExpressUnreasoned(stored.description),
};
