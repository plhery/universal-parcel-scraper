import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { withoutOwnPlace } from '../../providers/shared/result.js';

const wording = (scan: SameInstantScan) => scan.description.replace(/\s+/g, ' ').trim().toLowerCase();

/** One scan read twice: the same wording and place, and codes that agree when both carry one. */
function sameScan(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return wording(incoming) !== '' && wording(incoming) === wording(stored)
    && incoming.location.trim() === stored.location.trim()
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/**
 * A USPS scan an earlier release stored with its place repeated after its wording ("Arrived at USPS Facility,
 * EXAMPLE CITY IL DISTRIBUTION CENTER" there), read now without it.
 */
function ownPlace(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const description = withoutOwnPlace(stored.description, stored.location);
  return description !== stored.description && sameScan(incoming, { ...stored, description });
}

/** HuaHan's scans, and the USPS scans it relays, which a release reads without the place their wording repeated. */
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'huahan', storedSources: ['huahan'], requireProviderCode: false, matchEachScan: true,
  matches: (incoming, stored) => sameScan(incoming, stored) || ownPlace(incoming, stored),
};
