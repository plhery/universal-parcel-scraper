import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { hualeiReclockedPolicy } from '../gzyl/identity.js';
import { huayaAnnouncementZone } from './status.js';

const hualei = hualeiReclockedPolicy('huaya-express');

// Rows stored at the tracker's "SYSTEM", or with that place repeated at the head of their wording,
// are taken over by the same rows without it. So are the Italian last mile's stored on the platform's clock,
// and a delivering carrier's announcement stored at the destination's code.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...hualei,
  matches: (incoming, stored) => hualei.matches!(incoming, stored) || (huayaAnnouncementZone(incoming.description) !== undefined
    && incoming.location === '' && incoming.description === stored.description),
};
