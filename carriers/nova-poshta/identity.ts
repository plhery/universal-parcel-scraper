import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

// Earlier releases put the scans abroad back on Kyiv's wall clock and read it on the place's zone, an hour late in
// Poland and seven in New York. The instant Nova states shows that wall clock in Kyiv, so the scan takes over the row
// stored from it, by code and place.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'nova-poshta', storedSources: ['nova-poshta'], requireProviderCode: true, relabelledFrom: 'Europe/Kyiv',
};
