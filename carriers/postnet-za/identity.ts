import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

const REPEATED = /^(.+?)\s*\((.+)\)$/su;

// A row stored with its name repeated in brackets, "Out For Delivery (Out For Delivery)", keeps its row once the
// adapter reads the name once, at the same instant and place.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'postnet-za', storedSources: ['postnet-za'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => {
    const [, name, detail] = REPEATED.exec(stored.description.trim()) ?? [];
    return name !== undefined && name.toLowerCase() === detail!.trim().toLowerCase()
      && name === incoming.description.trim() && stored.location.trim() === incoming.location.trim();
  },
};
