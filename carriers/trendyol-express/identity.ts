import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';

const wording = (scan: SameInstantScan) => scan.description.replace(/\s+/g, ' ').trim().toLowerCase();

/** One scan read twice: the same wording and place, and codes that agree when both carry one. */
const sameScan = (incoming: SameInstantScan, stored: SameInstantScan) => wording(incoming) !== '' && wording(incoming) === wording(stored)
  && incoming.location.trim() === stored.location.trim()
  && (!incoming.providerCode || !stored.providerCode || incoming.providerCode === stored.providerCode);

// Trendyol's reply dates a scan to the millisecond. Its page, which earlier releases read, prints the minute.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'trendyol-express', storedSources: ['trendyol-express'], requireProviderCode: false, matchEachScan: true,
  matchWithinMinute: true, matches: sameScan,
};
