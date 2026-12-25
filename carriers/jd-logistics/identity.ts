import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { jdDomesticSite, jdDomesticWording, scanWording, withoutDeliveryPlace } from './wording.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');

/** The step a scan's wording gives, without the courier's contact, the partner's number or the place of a hand-over. */
const step = (value: string) => normalized(withoutDeliveryPlace(scanWording(value))).replace(/[（(【]+$/u, '');

// Scans stored before JD Logistics' operation codes were kept have none, and
// their stage came from their wording or from nothing. They take the code and
// its stage in place when the place and the step are unchanged: a scan shows
// the courier, the people and the place its sentence names, which a stored row
// may lack. A domestic row stored without a place takes the site its sentence
// names. A different code is a different scan. A domestic scan stored under
// its code can hold its sentence cut at a contact word ("已与", "您的快件将由",
// "…请您准备签收（"): the start of its step.
function matches(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  if (!incoming.providerCode || (stored.providerCode && stored.providerCode !== incoming.providerCode)
    || (normalized(incoming.location) !== normalized(stored.location)
      && (stored.location.trim() !== '' || incoming.location !== jdDomesticSite(incoming.description)))) return false;
  const earlier = step(stored.description);
  return [step(incoming.description), normalized(jdDomesticWording(incoming.description))].some((wording) => wording !== ''
    && (wording === earlier || (earlier !== '' && stored.providerCode === incoming.providerCode && wording.startsWith(earlier))));
}

export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'jd-logistics', storedSources: ['jd-logistics'], requireProviderCode: false,
  matchEachScan: true, matches,
};
