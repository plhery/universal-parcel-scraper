import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { isZtoSentOnWording, ztoEnglish, ztoMove } from './status.js';

const normalized = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** A trace in its Chinese label and one in its type's English: the same type and place. */
function sameInEnglish(chinese: SameInstantScan, english: SameInstantScan): boolean {
  const shown = ztoMove(chinese.providerCode, chinese.description, chinese.location.trim())?.english ?? ztoEnglish(chinese.providerCode, chinese.description);
  return shown !== undefined && normalized(shown) === normalized(english.description)
    && english.providerCode === chinese.providerCode && english.location.trim() === chinese.location.trim();
}

/** What an arrival or a departure is shown as, in either language, since ZTO's sentence is read. */
const MOVE = /^(?:快件已(?:到达|发往) |arrived at a (?:sorting center|carrier facility)$|left (?:the sorting center|a carrier facility) for )/;

/** A scan its sentence words, under the label it was stored with before that was read: a transit warehouse's signature, or a move. */
function asStored(scan: SameInstantScan): SameInstantScan {
  if (isZtoSentOnWording(scan.description)) return { ...scan, description: ztoEnglish('SIGNED', '已签收')! };
  return scan.providerCode === 'TRANSITING' && MOVE.test(normalized(scan.description)) ? { ...scan, description: ztoEnglish('TRANSITING', '运输中')! } : scan;
}

function same(a: SameInstantScan, b: SameInstantScan): boolean {
  return sameInEnglish(a, b) || sameInEnglish(b, a);
}

// Rows stored in ZTO's Chinese labels are taken over by the English row at the same instant, and
// rows stored in English by the Chinese one a reader of Chinese gets. A transit warehouse's signature takes over the
// row stored as any other, and an arrival or a departure the one stored as "In transit".
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'zto', storedSources: ['zto'], requireProviderCode: false, matchEachScan: true,
  matches: (incoming, stored) => {
    if (same(incoming, stored)) return true;
    // A stored move stays the scan its words tell: a departure never takes over an arrival's row.
    const read = asStored(incoming), kept = isZtoSentOnWording(stored.description) ? asStored(stored) : stored;
    if (read === incoming) return false;
    return same(read, kept) || (normalized(read.description) === normalized(kept.description)
      && read.providerCode === kept.providerCode && read.location.trim() === kept.location.trim());
  },
};
