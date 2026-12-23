import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesRereadLocation } from '../../core/catalog/locationIdentity.js';

/** A UTAPI location stored with its country twice ("Hebron, KY, US, US"), written once. */
function withoutRepeatedCountry(location: string): string {
  return location.replace(/, ([A-Z]{2}), \1$/, ', $1');
}

const read = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** A delivery stored as "Delivered" alone, whose words now say where the parcel was left ("Delivered, In/At Mailbox"), at its place. */
function saysWhereLeft(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return read(stored.description) === 'delivered' && read(incoming.description).startsWith('delivered, ')
    && read(incoming.location) === read(withoutRepeatedCountry(stored.location.trim()));
}

// UTAPI scans have no code. A scan stored with its country written twice keeps
// its row, its wording and its stage, and takes the location with it once, and
// a delivery keeps its row when it says where the parcel was left.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'dhl-ecommerce', storedSources: ['dhl-ecommerce'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => matchesRereadLocation(incoming, stored, withoutRepeatedCountry) || saysWhereLeft(incoming, stored),
};
