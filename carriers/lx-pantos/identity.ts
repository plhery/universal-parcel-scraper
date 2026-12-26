import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

// Every LX Pantos scan carries its event code. The hand-over to the delivering courier, stored in the tracker's words for
// a round, keeps its row in the words it now shows: at one instant, the code names the same scan.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'lx-pantos', storedSources: ['lx-pantos'], requireProviderCode: true,
};
