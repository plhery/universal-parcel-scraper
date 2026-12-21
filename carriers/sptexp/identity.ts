import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { hualeiIdentityPolicy } from '../gzyl/identity.js';

// Earlier releases read SPT's copies of GOFO's scans and label on Beijing's clock: the scan now read on GOFO's shows the
// same wall clock and takes over the row stored from it.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = { ...hualeiIdentityPolicy('sptexp'), relabelledFrom: 'Asia/Shanghai' };
