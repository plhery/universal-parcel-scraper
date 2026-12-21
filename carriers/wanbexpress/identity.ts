import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();

// Earlier releases read CTT Portugal's steps on a parcel CTT Express takes there on Madrid's clock: read on Lisbon's, a
// step shows the wall clock the stored row's instant shows in Madrid, and takes that row over.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'wanbexpress', storedSources: ['wanbexpress'], requireProviderCode: false, matchEachScan: true,
  matches: (incoming: SameInstantScan, stored: SameInstantScan) => normalized(incoming.description) !== ''
    && normalized(incoming.description) === normalized(stored.description)
    && normalized(incoming.location) === normalized(stored.location) && incoming.providerCode === stored.providerCode,
  relabelledFrom: 'Europe/Madrid',
};
