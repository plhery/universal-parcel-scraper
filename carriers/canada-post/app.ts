import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

// Scans relayed from other posts kept Canada Post's -05:00 or -04:00 until
// October 2026, and those whose country, office or town gives a clock now show
// its offset. The old label is read as -05:00, the one Canada Post gives them in
// winter and often in summer; a row stored under another label is found by its
// wall clock, which `localClocks` in carrier.json asks for.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'canada-post', storedSources: ['canada-post'], requireProviderCode: true, relabelledFrom: 'Etc/GMT+5',
};
