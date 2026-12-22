import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { jAndTMxEnglishLabel, jAndTMxLabel } from './status.js';
import { jAndTMxHubStep } from './wording.js';

// A scan's label: its code when its sentence tells it, else the words before its sentence.
const label = (scan: SameInstantScan) => jAndTMxEnglishLabel(scan.providerCode || jAndTMxLabel(scan.description));

// The tracker writes its scans in the reader's language, so a parcel read by readers of Spanish and
// English gets each scan in both. At one instant and place, a scan takes over the row stored under the
// same label in either language: a move between hubs when the row tells the same move, or was stored
// with the label alone.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'j-and-t-mx', storedSources: ['j-and-t-mx'], requireProviderCode: false, matchEachScan: true,
  matches: (incoming, stored) => {
    if (label(incoming) !== label(stored) || incoming.location.trim() !== stored.location.trim()) return false;
    const [step, storedStep] = [jAndTMxHubStep(incoming.description), jAndTMxHubStep(stored.description)];
    return step === null || storedStep === null || step === storedStep;
  },
};
