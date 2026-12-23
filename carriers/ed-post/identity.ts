import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { hualeiIdentityPolicy } from '../gzyl/identity.js';
import { jtBrazilCity, withoutGluedStatus } from './status.js';

// The words of J&T Express Brazil's customs rows as they were stored before the shared cleaning put back the ç and ã
// GBK loses, the question mark read as a space: "desembara o aduaneiro", "desembara ada pela aduana", "Revis o".
const STORED_LETTERS: readonly (readonly [RegExp, string])[] = [[/\b(desembara) (o|ad[ao]s?)\b/gi, '$1ç$2'], [/\b(revis) (o)\b/gi, '$1ã$2']];

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');

/**
 * Whether a row is stored as ED POST's were before the adapter dropped the status the tracker glues to every row it
 * copies and put back the letters GBK loses ("…desembara o aduaneirotransit"), and the incoming scan is that row as
 * the adapter now reads it, at the same place. A J&T Express Brazil row was stored without a place too, and takes the
 * city its words start with.
 */
export function matchesRereadEdPostRow(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const reread = STORED_LETTERS.reduce((text, [lost, letters]) => text.replace(lost, letters), withoutGluedStatus(stored.description));
  if (normalized(reread) !== normalized(incoming.description)) return false;
  const [place, savedPlace] = [normalized(incoming.location), normalized(stored.location)];
  return place === savedPlace ? reread !== stored.description : !savedPlace && place === normalized(jtBrazilCity(incoming.description));
}

// ED POST's rows as the shared client rereads them, and as its own adapter now reads them, whatever stage the map
// gives the new reading.
const hualei = hualeiIdentityPolicy('ed-post');
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  ...hualei, matches: (incoming, stored) => hualei.matches!(incoming, stored) || matchesRereadEdPostRow(incoming, stored),
};
