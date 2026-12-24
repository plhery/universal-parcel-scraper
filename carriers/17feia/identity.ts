import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { matchesLocationEnrichment } from '../../core/catalog/locationIdentity.js';

// A truck's border row stored before the country it reached became its place, and a row stored with only its country
// before its town was read, keep their instant, wording and stage, and gain the place.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: '17feia', storedSources: ['17feia'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => matchesLocationEnrichment(incoming,
    /^[A-Z]{2}$/.test(stored.location) && incoming.location.endsWith(`, ${stored.location}`) ? { ...stored, location: '' } : stored),
};
