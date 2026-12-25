import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

// SkyPostal relays Prindel's scans in Colombia at Prindel's own instant and names
// the parcel's destination where Prindel names the town of the scan, so one scan
// read from the two sources differs by its place alone: its instant and code name it.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'skypostal', storedSources: ['skypostal'], requireProviderCode: true,
};
