import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { isZtoSentOnWording, ztoEnglish } from './status.js';

const normalized = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** A trace in its Chinese label and one in its type's English: the same type and place. */
function sameInEnglish(chinese: SameInstantScan, english: SameInstantScan): boolean {
  const shown = ztoEnglish(chinese.providerCode, chinese.description);
  return shown !== undefined && normalized(shown) === normalized(english.description)
    && english.providerCode === chinese.providerCode && english.location.trim() === chinese.location.trim();
}

/** A transit warehouse's signature under the label it was stored with before its sentence was read. */
const asStored = (scan: SameInstantScan): SameInstantScan =>
  isZtoSentOnWording(scan.description) ? { ...scan, description: ztoEnglish('SIGNED', '已签收')! } : scan;

function same(a: SameInstantScan, b: SameInstantScan): boolean {
  return sameInEnglish(a, b) || sameInEnglish(b, a);
}

// Rows stored in ZTO's Chinese labels are taken over by the English row at the same instant, and
// rows stored in English by the Chinese one a reader of Chinese gets. A transit warehouse's signature takes over the
// row stored as any other.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'zto', storedSources: ['zto'], requireProviderCode: false, matchEachScan: true,
  matches: (incoming, stored) => {
    if (same(incoming, stored)) return true;
    if (!isZtoSentOnWording(incoming.description)) return false;
    const [read, kept] = [asStored(incoming), asStored(stored)];
    return same(read, kept) || (normalized(read.description) === normalized(kept.description)
      && read.providerCode === kept.providerCode && read.location.trim() === kept.location.trim());
  },
};
