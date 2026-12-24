import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

/**
 * A shelf scan stored under the label of the courier's round, `Delivering`, and perhaps without its branch's country,
 * keeps its row.
 */
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'j-and-t-middle-east', storedSources: ['j-and-t-middle-east'], requireProviderCode: true,
  matchEachScan: true,
  matches: (incoming, stored) => incoming.description === 'Shelf Scan' && stored.description === 'Delivering'
    && (incoming.location === stored.location || Boolean(stored.location) && incoming.location.startsWith(`${stored.location}, `)),
};
