import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { matchesLocationEnrichment } from '../../core/catalog/locationIdentity.js';

// A truck's border row stored before the country it reached became its place keeps its instant,
// wording and stage, and gains the country in place.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: '17feia', storedSources: ['17feia'], requireProviderCode: false,
  matchEachScan: true,
  matches: matchesLocationEnrichment,
};
