import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { shownLandmarkWording } from './status.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();

// The row of a parcel put on a pallet, stored with the pallet it names, is the row shown now without it, at the same
// instant and place.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'landmark-global',
  storedSources: ['landmark-global'],
  requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => normalized(incoming.description) !== ''
    && normalized(incoming.description) === normalized(shownLandmarkWording(stored.description.trim()))
    && normalized(incoming.location) === normalized(stored.location),
};
