import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { isSpxBrFindingOf, spxBrHubPlace, spxBrHubWording, spxBrPlacedText, spxBrPostedText, spxBrStageWording, spxBrUnreasoned, spxBrWording } from './parser.js';

// A row's wording is compared as it is shown now, without what an empty place leaves at its end.
// A scan stored with its centre, origin or port in its wording reads the same
// wording without it, at the same instant, with that place or the reply's own.
// A posting stored with its drop-off point's town in its wording reads it as its place.
// A scan stored without a place takes the one the reply gives it.
// A delivery stored without who took the parcel reads the same wording with them.
// A failed delivery stored without the courier's reason reads the same wording with it.
// A customs check stored without what customs found reads the same wording with it.
// A fleet scan stored with a hub's code, in its place or its wording, reads it as that hub's place.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'spx-br', storedSources: ['spx-br'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, row) => {
    if (incoming.description === '' || incoming.providerCode !== row.providerCode) return false;
    const stored = { ...row, description: spxBrWording(spxBrHubWording(row.description)), location: spxBrHubPlace(row.location) };
    const samePlace = incoming.location === stored.location || stored.location === '';
    if (incoming.description === stored.description) return samePlace;
    if (samePlace && spxBrPostedText(stored.description).description === incoming.description) return true;
    if (samePlace && spxBrStageWording(incoming.description) === stored.description) return true;
    if (samePlace && incoming.stage === 'failed_attempt'
      && spxBrUnreasoned(incoming.description) === stored.description.replace(/\.$/, '')) return true;
    if (samePlace && isSpxBrFindingOf(incoming.providerCode ?? '', incoming.description, stored.description)) return true;
    const placed = spxBrPlacedText(stored.description);
    return placed.description === incoming.description
      && (incoming.location === stored.location || (stored.location === '' && incoming.location === placed.location));
  },
};
