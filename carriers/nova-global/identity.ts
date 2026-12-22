import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { countryCode } from '../../core/time/index.js';

/** One place: the same words, or one country named in a language ("Ukraine") and by its code ("UA"). */
function samePlace(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const [one, other] = [incoming.location.trim(), stored.location.trim()];
  const country = countryCode(one);
  return one === other || (country !== null && country === countryCode(other));
}

// The tracker words one scan in English or in Ukrainian by the language it is asked in, under the same code. A scan
// takes over the row stored in the other language, by instant, code and country. Earlier releases also read the clock of
// a scan abroad on the site's zone, an hour late in Poland and seven in New York, where the tracker writes Kyiv's.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'nova-global', storedSources: ['nova-global'], requireProviderCode: true, matchEachScan: true,
  matches: samePlace, relabelledFrom: 'Europe/Kyiv',
};
