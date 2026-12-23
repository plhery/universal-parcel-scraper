import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

// Every Speedaf scan carries its action code. A Chinese warehouse's row stored with its labels in the wording now shows
// the city as its place and the wording without them: both change at once, so the code names the same scan at its instant.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'speedaf', storedSources: ['speedaf'], requireProviderCode: true,
};
