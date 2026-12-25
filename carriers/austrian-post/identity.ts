import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { matchesLocationEnrichment, matchesRereadLocation } from '../../core/catalog/locationIdentity.js';

// `PLZ` and a postcode, or `PLZ` and a country code with part of a postcode or
// none ("PLZ DE"), names the delivery area. A partner's scan abroad adds the
// country's name ("PLZ 12345, Deutschland").
const DELIVERY_AREA = /^PLZ(?:\s*(?<postcode>\d{4,5})|\s+(?<country>[A-Z]{2})(?<part>(?:\s+[A-Z\d]{1,5}){0,2}))(?:,\s*(?<name>\p{L}[\p{L} .'-]*))?$/iu;
const FACILITY = /^(.+?),\s*PLZ\s*(\d{4,5})$/i;
// The notice of a round that failed pads the four digits of its postcode with two zeros.
const PADDED = /^(PLZ \d{4})00$/i;
// The word before a partner's town ("PLZ Beispielort, Italien") or an office's code ("PLZ ATVIEA"). The network's name
// and "System" after it are no place: the country that follows them is.
const LABEL = /^PLZ (?:(?:Eurodis|System)(?:, |$))?/i;

/**
 * The place of a scan, without the word for a postcode: a facility and the
 * postcode after it ("Zustellbasis Beispielort, 8762"), the delivery area's
 * postcode and country ("9873", "12345, Deutschland", "DE"), or the town or
 * office a partner names.
 */
export function austrianPostPlace(place: string): string {
  const given = place.replace(/\s+/g, ' ').trim().replace(PADDED, '$1');
  const facility = FACILITY.exec(given);
  if (facility) return `${facility[1]}, ${facility[2]}`;
  const area = DELIVERY_AREA.exec(given)?.groups;
  if (!area) return given.replace(LABEL, '');
  return [area.postcode ?? area.part?.trim(), area.name ?? area.country?.toUpperCase()].filter(Boolean).join(', ');
}

/** A facility stored without the postcode its scan gives. */
const gainedPostcode = (incoming: string) => (stored: string) => (
  incoming.replace(/, \d{4,5}$/, '') === stored ? incoming : stored);

// A scan stored with the word for a postcode in its place, without the postcode or without a place keeps its row.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'austrian-post', storedSources: ['austrian-post'], requireProviderCode: false,
  matchEachScan: true,
  // A partner's scan abroad kept Vienna's offset on its own wall clock until December 2026.
  relabelledFrom: 'Europe/Vienna',
  matches: (incoming, stored) => matchesLocationEnrichment(incoming, stored)
    || matchesRereadLocation(incoming, stored, austrianPostPlace)
    || matchesRereadLocation(incoming, stored, gainedPostcode(incoming.location)),
};
