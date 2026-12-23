import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesLocationEnrichment } from '../../core/catalog/locationIdentity.js';
import { classifyCiblexStatus } from './status.js';

/** The one wording every problem of a stage was once stored in, whatever its label. */
const GENERAL_WORDING: ReadonlyMap<string, string> = new Map([['exception', 'Shipment exception'], ['failed_attempt', 'Delivery issue']]);

/**
 * A problem stored before its label had words of its own: in its stage's general wording, or in
 * Ciblex's own label when the map did not read it. The place is the same, or gained as below.
 */
function matchesRewordedProblem(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const general = GENERAL_WORDING.get(incoming.stage);
  if (!general || !['', incoming.location.trim()].includes(stored.location.trim())) return false;
  const wording = stored.description.trim();
  return (wording === general && stored.stage === incoming.stage)
    || classifyCiblexStatus(wording).description === incoming.description.trim();
}

// Scans stored before their depot's town became their location keep their
// instant, wording and stage, and gain the town in place.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'ciblex', storedSources: ['ciblex'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => matchesLocationEnrichment(incoming, stored) || matchesRewordedProblem(incoming, stored),
};
