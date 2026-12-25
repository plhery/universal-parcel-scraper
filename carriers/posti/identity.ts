import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesDroppedLocation, matchesRereadLocation } from '../../core/catalog/locationIdentity.js';
import { countryCode } from '../../core/time/index.js';

const label = (location: string) => location.replace(/\s+/g, ' ').trim().toLocaleUpperCase('fi-FI');

/**
 * Whether a scan's town is Posti's "ULKOMAILLA" ("abroad"), or "Skannaus
 * ulkomailla IPS" ("scan abroad"), which it gives, untranslated, to scans
 * outside Finland. It names no place, and the public reply carries no country
 * to put in its stead.
 */
export function isPostiAbroadLabel(location: string): boolean {
  return ['ULKOMAILLA', 'SKANNAUS ULKOMAILLA IPS'].includes(label(location));
}

/**
 * Whether a scan's town names no place: the abroad label, "Posti kuljetus" ("Posti transport"), also written as one
 * word, on a scan between two sites, or the tool that sends the recipient its messages.
 */
export function isPostiPlacelessLabel(location: string): boolean {
  return isPostiAbroadLabel(location) || label(location).replace(/ /g, '') === 'POSTIKULJETUS' || label(location) === 'NTF NOTIFICATION TOOL';
}

/**
 * The place a scan's town names: none for such a label, and a site of SmartPosti's network abroad, written with its
 * country ahead ("-LT-Kaunas"), by its town and country, or by the country alone ("-EE-SmartPosti Estonia").
 */
export function postiPlace(city: string): string {
  if (isPostiPlacelessLabel(city)) return '';
  const [, country, site] = /^-([A-Z]{2})-(?:SmartPosti )?(.+)$/i.exec(city.trim()) ?? [];
  if (!country || !site || countryCode(country) !== country) return city;
  return countryCode(site) === country ? site : `${site}, ${country}`;
}

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('fi-FI');

/** The stored wording with the full stop the adapter now ends a status with before its explanation. */
function stoppedStatus(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const [wording, saved] = [normalized(incoming.description), normalized(stored.description)];
  if (wording.length !== saved.length + 1 || incoming.stage !== stored.stage
    || normalized(incoming.location) !== normalized(stored.location)) return false;
  for (let stop = wording.indexOf('. '); stop > 0; stop = wording.indexOf('. ', stop + 1)) {
    if (wording.slice(0, stop) + wording.slice(stop + 1) === saved) return true;
  }
  return false;
}

// Scans stored with such a label as their location lose it and keep their row,
// as do scans stored with a site as Posti writes it, or with a status run into its explanation. A copy of an
// origin post's scan, once stored on Helsinki's clock, keeps its row on that
// post's.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'posti', storedSources: ['posti'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => matchesDroppedLocation(incoming, stored, isPostiPlacelessLabel) || matchesRereadLocation(incoming, stored, postiPlace)
    || stoppedStatus(incoming, stored),
  relabelledFrom: 'Europe/Helsinki',
};
