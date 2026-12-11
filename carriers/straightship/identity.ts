import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');

// A release that takes a row's place out of its wording, as a town that carries its county in brackets of its own, gives
// the row that place: the row stored with the bracket still in its wording, whatever the City column gave it as its
// place, is that scan.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'straightship', storedSources: ['straightship'], requireProviderCode: false, matchEachScan: true,
  matches(incoming, stored) {
    const wording = normalized(incoming.description);
    const location = incoming.location.trim();
    if (!wording) return false;
    if (wording === normalized(stored.description)) return location === stored.location.trim();
    return location !== '' && normalized(stored.description) === normalized(`${incoming.description} (${location})`);
  },
};
