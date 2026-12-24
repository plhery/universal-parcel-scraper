import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

// A row stored with its office and town at the head of its words ("<office>, <town> - <words>") keeps its row once the
// adapter gives them as the scan's place.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'israel-post', storedSources: ['israel-post'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => !stored.location.trim() && Boolean(incoming.location.trim())
    && stored.description.trim() === `${incoming.location.trim()} - ${incoming.description.trim()}`,
};
