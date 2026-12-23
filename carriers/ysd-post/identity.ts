import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { ysdPostWording } from './status.js';

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
const same = (one: string, other: string) => letters(one) !== '' && letters(one) === letters(other);

/**
 * A partner's record of the last-mile number stored with the partner's site and telephone is the scan now shown in the
 * line's own words, at the same instant and place. Many of the line's rows carry no code, and without a policy new
 * words need one. Any other row keeps the match of a carrier without a policy: the same words, or the same place and
 * code, at the same stage.
 */
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'ysd-post', storedSources: ['ysd-post'], requireProviderCode: false, matchEachScan: true,
  matches(incoming, stored) {
    const code = incoming.providerCode;
    if (code && stored.providerCode && code !== stored.providerCode) return false;
    const placed = letters(incoming.location) === letters(stored.location);
    const reworded = ysdPostWording(stored.description);
    if (reworded !== stored.description && placed && same(reworded, incoming.description)) return true;
    if (['', 'unknown'].includes(incoming.stage) || incoming.stage !== stored.stage) return false;
    return same(incoming.description, stored.description)
      || !['', 'unknown'].includes(code.toLowerCase()) && code === stored.providerCode && placed;
  },
};
