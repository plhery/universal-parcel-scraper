import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { matchesRereadLocation } from '../../core/catalog/locationIdentity.js';
import { hualeiIdentityPolicy } from '../gzyl/identity.js';
import { bytPlace } from './place.js';

const hualei = hualeiIdentityPolicy('byt');

// Earlier releases read USPS's rows and BYT's own beside them on Beijing's clock and showed USPS's place as written,
// "TOWN;ST;;-05:00": such a row is the scan now read under its offset, at its place read as "TOWN, ST, US", or none.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...hualei,
  matches: (incoming, stored) => hualei.matches!(incoming, stored) || matchesRereadLocation(incoming, stored, bytPlace),
  relabelledFrom: 'Asia/Shanghai',
};
