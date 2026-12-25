import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { matchesLocationEnrichment, matchesRereadLocation } from '../../core/catalog/locationIdentity.js';

// A country in brackets and again after its town, "Sampletown (ES), ES", and DPD's own name where a place would go.
const reread = (location: string): string => (/^DPD$/i.test(location) ? '' : location.replace(/(\(([A-Z]{2})\)), \2$/, '$1'));

// A truck's border row stored before the country it reached became its place, and a row stored with only its country
// before its town was read, keep their instant, wording and stage, and gain the place. So does one stored with a place
// that is now written otherwise. A milestone stored under a neighbour's or the destination's offset and now read on
// Beijing time shows the same wall clock, and takes its row over.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: '17feia', storedSources: ['17feia'], requireProviderCode: false,
  matchEachScan: true, matchWallClock: true,
  matches: (incoming, stored) => matchesRereadLocation(incoming, stored, reread) || matchesLocationEnrichment(incoming,
    /^[A-Z]{2}$/.test(stored.location) && incoming.location.endsWith(`, ${stored.location}`) ? { ...stored, location: '' } : stored),
};
