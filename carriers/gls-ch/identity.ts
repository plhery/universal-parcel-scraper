import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { glsEnglish } from './language.js';

/** One place, whether or not both scans give its postcode, the last part of a location. */
const samePlace = (left: string, right: string) => left === right || left.startsWith(`${right}, `) || right.startsWith(`${left}, `);

/**
 * The GLS group service's scans, for each carrier whose adapter reads it. The adapters word a scan
 * in the reader's language from the English they read (`glsWorded`). At one instant and place, a scan
 * worded in one language takes over the row stored in another when both word the same English sentence,
 * with provider codes that agree when both carry one.
 */
export function glsIdentityPolicy(carrier: string): SameInstantIdentityPolicy {
  const matches = (incoming: SameInstantScan, stored: SameInstantScan) => {
    if (normalizeStatusWording(incoming.description) === normalizeStatusWording(stored.description)) return false;
    const read = new Set(glsEnglish(stored.description));
    return glsEnglish(incoming.description).some((english) => read.has(english))
      && samePlace(incoming.location.trim(), stored.location.trim())
      && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
  };
  return { sourceCarrierId: carrier, storedSources: [carrier], requireProviderCode: false, matchEachScan: true, matches };
}
