import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

// The localizador words a scan in the language a lookup asks for, so a scan
// stored in one language takes another's wording in place: at one instant,
// the event code names the same scan. An origin post's scans on an item from
// abroad, and a Canary Islands delivery unit's, kept the Madrid reading until
// October 2026 and now show their own clock. The envelope gives only the
// newest scan its place, so the same scan without it, in a later reply, is no
// match for the row stored with it.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'correos-spain', storedSources: ['correos-spain'], requireProviderCode: true, relabelledFrom: 'Europe/Madrid',
  placesNewestScanOnly: true,
  matches: (incoming, stored) => !stored.location.trim() || Boolean(incoming.location.trim()),
};
