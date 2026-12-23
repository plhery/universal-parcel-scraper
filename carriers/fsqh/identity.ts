import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { hualeiIdentityPolicy } from '../gzyl/identity.js';
import { fsqhEnglish } from './status.js';

// A row stored in Chinese, or in both languages, is taken over by the same row in English at the same instant and
// place, as are the shared client's other rereadings.
const translated = translatedScanPolicy('fsqh', (wording) => fsqhEnglish(null, wording));
const shared = hualeiIdentityPolicy('fsqh');
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...shared,
  matches: (incoming, stored) => translated.matches!(incoming, stored) || shared.matches!(incoming, stored),
};
