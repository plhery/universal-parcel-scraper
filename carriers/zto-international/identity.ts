import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesDroppedLocation } from '../../core/catalog/locationIdentity.js';

const wording = (scan: SameInstantScan) => scan.description.replace(/\s+/g, ' ').trim().toLowerCase();

/** One scan, by its wording and place, and its code when both carry one. */
function sameScan(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return wording(incoming) !== '' && wording(incoming) === wording(stored)
    && incoming.location.trim() === stored.location.trim()
    && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);
}

/** An order's row, whose place earlier releases read from its Chinese words, "order created". */
const orderWithoutPlace = (incoming: SameInstantScan, stored: SameInstantScan) =>
  matchesDroppedLocation(incoming, stored, (location) => location === '订单创建成功');

// Earlier releases left the scans on wall clocks, dated on their place's or
// destination's zone for Node lookups. Read on Shanghai's clock, a scan shows
// the same wall clock under another offset and takes over the row stored from it.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'zto-international', storedSources: ['zto-international'], requireProviderCode: false,
  matchEachScan: true, matchWallClock: true,
  matches: (incoming, stored) => sameScan(incoming, stored) || orderWithoutPlace(incoming, stored),
};
