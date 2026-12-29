import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { matchesRereadLocation } from '../../core/catalog/locationIdentity.js';
import { hualeiReclockedPolicy } from '../gzyl/identity.js';

const policy = hualeiReclockedPolicy('shengao');

/**
 * A row's words once, without the place a partner writes after them, alone or with the same words again after it
 * ("Pick Up,SZX", "Handover to airline,CN,Handover to airline"), a space before the place or not, or before them
 * ("US,Shipment has arrived in the destination region …"): the place is the row's location.
 */
export function wordsOnce(description: string, location: string): string {
  const [first = '', again, ...rest] = location ? description.split(`,${location}`) : [];
  const words = first.trimEnd();
  if (location && description.startsWith(`${location},`)) return description.slice(location.length + 1).trimStart() || description;
  return words && !rest.length && (again === '' || again === `,${words}`) ? words : description;
}

/**
 * Its tenant's, a row stored at "York" taken over by the scan at New York, whose first word the line drops, and one
 * stored with its place after its words by the scan without it.
 */
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...policy,
  matches: (incoming, stored) => policy.matches!(incoming, stored)
    || matchesRereadLocation(incoming, stored, (location) => (location === 'York' ? 'New York, NY' : location))
    || (incoming.description !== stored.description && incoming.location === stored.location && incoming.description === wordsOnce(stored.description, stored.location)),
};
