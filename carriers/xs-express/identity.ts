import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { hualeiIdentityPolicy } from '../gzyl/identity.js';

const hualei = hualeiIdentityPolicy('xs-express');
const words = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Earlier releases cut the sorting centre off the partner's sentence and kept it as the place alone, "Parcel received at":
// such a row is the scan now worded whole at that place.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...hualei,
  matches: (incoming, stored) => hualei.matches!(incoming, stored)
    || (stored.location.trim() !== '' && words(incoming.location) === words(stored.location)
      && words(incoming.description) === words(`${stored.description} ${stored.location}`)),
};
