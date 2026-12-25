import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { countryCode } from '../../core/time/index.js';
import { posteItalianeMovementWordings } from './status.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleUpperCase('it-IT');
const TOWN = / \([A-Z]{2}\)$/;
/** What an office's place adds after its name: its town, its postcode or both, then the country; an office called after its town adds the province. */
const OFFICE = /^(?:, [^,]+| \([A-Z]{2}\))(?:, \d{5})?, IT$/;
/** What an office's place ended in when its town was not read. */
const POSTCODE_ALONE = /, \d{5}, IT$/;

/**
 * The country a scan abroad names as its only place, in Italian, as "GRAN BRETAGNA" for an item Poste
 * sent to the United Kingdom once Royal Mail's international office has it. Italy, a code or any other
 * place names none.
 */
export function posteItalianeCountryAbroad(place: string): string | null {
  const code = /^\p{L}[\p{L}' .-]{3,58}$/u.test(place.trim()) ? countryCode(place) : null;
  return code && code !== 'IT' ? code : null;
}

// Poste scans have no code. A depot scan stored before its town and province
// were read gains them in place, as a scan abroad stored without a place gains
// its country, and one stored with the town and province alone gains the
// country after them, and one stored with its office alone, or with the
// office's postcode, gains the office's town; its wording still names the same scan.
// A registered-mail movement stored as the bare end of its sentence now reads
// with its box's label in front. A foreign post's scan, once stored with its wall clock on Rome's zone, keeps
// its row on that post's own clock (`relabelledFrom`).
function matches(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const wording = normalized(incoming.description);
  const location = normalized(incoming.location);
  const savedLocation = normalized(stored.location);
  const savedOffice = savedLocation.replace(POSTCODE_ALONE, '');
  return Boolean(wording)
    && [stored.description, ...posteItalianeMovementWordings(stored.description)].some(saved => normalized(saved) === wording)
    && (location === savedLocation || (TOWN.test(savedLocation) && location === `${savedLocation}, IT`)
      || (Boolean(savedOffice) && location.startsWith(savedOffice) && OFFICE.test(location.slice(savedOffice.length)))
      || (!savedLocation && (/ \([A-Z]{2}\), IT$/.test(location) || posteItalianeCountryAbroad(location) !== null)));
}

export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'poste-italiane', storedSources: ['poste-italiane'], requireProviderCode: false, matchEachScan: true, matches,
  relabelledFrom: 'Europe/Rome',
};
