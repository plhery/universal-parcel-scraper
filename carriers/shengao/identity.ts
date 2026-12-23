import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { matchesRereadLocation } from '../../core/catalog/locationIdentity.js';
import { hualeiReclockedPolicy } from '../gzyl/identity.js';

const policy = hualeiReclockedPolicy('shengao');

/** Its tenant's, and a row stored at "York" taken over by the scan at New York, whose first word the line drops. */
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...policy,
  matches: (incoming, stored) => policy.matches!(incoming, stored)
    || matchesRereadLocation(incoming, stored, (location) => (location === 'York' ? 'New York, NY' : location)),
};
