import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { dpdPlEnglish } from './status.js';

const translated = translatedScanPolicy('dpd-pl', dpdPlEnglish);

// The page words a scan in English or Polish, as its session asks. At one
// instant, a scan in one language takes over the row stored in the other when
// its wording translates the stored one. A scan in its depot's town takes over
// the row stored without a place, in either language.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...translated,
  matches: (incoming, stored) => {
    if (translated.matches?.(incoming, stored)) return true;
    if (!incoming.location.trim() || stored.location.trim()) return false;
    return normalizeStatusWording(incoming.description) === normalizeStatusWording(stored.description)
      || translated.matches?.({ ...incoming, location: '' }, stored) === true;
  },
};
