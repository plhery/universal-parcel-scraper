import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { glsEnglish } from './language.js';

/** The words of a place in no order and, apart, its postcode: the last part of a location stored as "Germany Berlin, 01067". */
function placeWords(location: string): { words: string; postcode: string } {
  const parts = location.toLowerCase().split(/[\s,]+/).filter(Boolean).sort();
  return { words: parts.filter((part) => !/\d/.test(part)).join(' '), postcode: parts.filter((part) => /\d/.test(part)).join(' ') };
}

/** One place, with its town or its country first, whether or not both scans give its postcode. */
function samePlace(left: string, right: string): boolean {
  const [one, other] = [placeWords(left), placeWords(right)];
  return one.words === other.words && (!one.postcode || !other.postcode || one.postcode === other.postcode);
}

/**
 * The GLS group service's scans, for each carrier whose adapter reads it. The adapters word a scan
 * in the reader's language from the English they read (`glsWorded`). At one instant and place, a scan
 * worded in one language takes over the row stored in another when both word the same English sentence,
 * with provider codes that agree when both carry one. So does a scan in the same words whose place was stored with its
 * country before its town.
 */
export function glsIdentityPolicy(carrier: string): SameInstantIdentityPolicy {
  const matches = (incoming: SameInstantScan, stored: SameInstantScan) => {
    const worded = normalizeStatusWording(incoming.description) === normalizeStatusWording(stored.description);
    if (worded && incoming.location.trim() === stored.location.trim()) return false;
    const read = new Set(glsEnglish(stored.description));
    return (worded || glsEnglish(incoming.description).some((english) => read.has(english)))
      && samePlace(incoming.location, stored.location)
      && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
  };
  return { sourceCarrierId: carrier, storedSources: [carrier], requireProviderCode: false, matchEachScan: true, matches };
}
