import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { classifyCorreosExpressDescription, correosExpressDescriptionLabel, correosExpressSituationKey } from './status.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleUpperCase('es-ES');
// The neutral wording a scan with an unrecognized label is stored under.
const NEUTRAL = 'TRACKING UPDATE';

// A scan stored under the neutral wording before its label was recognized
// takes its label and stage in place, and one stored without the fixed
// explanation of its label takes it; the town still names the same scan. A
// scan stored in Spanish takes its Portuguese wording in place, and the
// reverse: both pages show one history with the same clocks and places, and
// the label names the same situation in both. When the form does not answer,
// the localizador's history stands in for it: the same scans, to the second
// and without a locality. Such a scan and the form's row of its situation,
// to the minute and at its town, are one scan, whichever was stored first. A
// neutral row takes a label only at its own place: the localizador also lists
// scans the form leaves out, which would leave the form's row two candidates.
// A row stored with its label alone takes the words the form writes after it,
// also when they tell which other situation the label stands for.
function matches(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const location = normalized(incoming.location), savedLocation = normalized(stored.location);
  if (location !== savedLocation && location && savedLocation) return false;
  const wording = normalized(incoming.description);
  if (!wording) return false;
  if (wording === normalized(stored.description)) return true;
  if (classifyCorreosExpressDescription(incoming.description) === undefined) return false;
  if (normalized(stored.description) === NEUTRAL) return location === savedLocation;
  if (normalized(stored.description) === normalized(incoming.description.split('.')[0]!)) return true;
  const situation = (scan: SameInstantScan) => correosExpressSituationKey(correosExpressDescriptionLabel(scan.description));
  return situation(incoming) === situation(stored);
}

export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'correos-express', storedSources: ['correos-express'], requireProviderCode: false,
  matchEachScan: true, matches, matchWithinMinute: true,
};
