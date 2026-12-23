import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { anserxTownRow } from './place.js';

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
const same = (one: string, other: string) => letters(one) !== '' && letters(one) === letters(other);

/**
 * A row stored with its town and ZIP code, or its state, in its words and only "US" as its place is the scan now shown
 * at that place without them, at the same instant and under the same code. Any other row keeps the match of a carrier
 * without a policy: the same words, or the same place and code, at the same stage.
 */
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'anserx', storedSources: ['anserx'], requireProviderCode: false, matchEachScan: true,
  matches(incoming, stored) {
    const code = incoming.providerCode;
    if (code && stored.providerCode && code !== stored.providerCode) return false;
    const moved = anserxTownRow(stored.location.trim(), stored.description.trim());
    if (moved && same(moved.wording, incoming.description) && same(moved.place, incoming.location)) return true;
    if (['', 'unknown'].includes(incoming.stage) || incoming.stage !== stored.stage) return false;
    return same(incoming.description, stored.description)
      || !['', 'unknown'].includes(code.toLowerCase()) && code === stored.providerCode && letters(incoming.location) === letters(stored.location);
  },
};
