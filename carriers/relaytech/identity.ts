import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

const words = (description: string) => description.replace(/ \(.*\)$/, '').trim().toLowerCase();

// The reply gives a delay's reason and a return's beside the scans, a delay's only while the parcel is held: a scan
// keeps its row when the reason after its words comes or goes.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'relaytech', storedSources: ['relaytech'], requireProviderCode: true, matchEachScan: true,
  matches: (incoming, stored) => words(incoming.description) === words(stored.description),
};
