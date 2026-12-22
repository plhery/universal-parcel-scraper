import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { jAndTWording, withoutCourtesy } from './wording.js';

export { withoutCourtesy };

const wording = (description: string) => description.replace(/\s+/g, ' ').trim();

/** The same scan stored with the closing courtesy, or without the courier, the depot and the phones its sentence names. */
function sameSentence(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const sentence = jAndTWording(incoming.description);
  return Boolean(sentence) && wording(incoming.description) !== wording(stored.description) && sentence === jAndTWording(stored.description)
    && incoming.stage === stored.stage && incoming.location.trim() === stored.location.trim();
}

// A scan stored in either form keeps its row.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'j-and-t-au', storedSources: ['j-and-t-au'], requireProviderCode: false,
  matchEachScan: true,
  matches: sameSentence,
};
