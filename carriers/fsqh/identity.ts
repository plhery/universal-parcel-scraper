import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { hualeiReclockedPolicy } from '../gzyl/identity.js';
import { fsqhEnglish } from './status.js';

// A row stored in Chinese, or in both languages, is taken over by the same row in English at the same instant and
// place, as are the shared client's other rereadings, and a copy of USPS's scan once read on Beijing's clock.
const translated = translatedScanPolicy('fsqh', (wording) => fsqhEnglish(null, wording));
const shared = hualeiReclockedPolicy('fsqh');
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...shared,
  matches: (incoming, stored) => translated.matches!(incoming, stored) || shared.matches!(incoming, stored),
};
