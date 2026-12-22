import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { matchesLocationEnrichment, matchesRereadLocation } from '../../core/catalog/locationIdentity.js';

// `PLZ` and a postcode, or `PLZ` and a country code with part of a postcode or
// none ("PLZ DE"), names the delivery area. A partner's scan abroad adds the
// country's name ("PLZ 12345, Deutschland"); a depot the partner names after
// `PLZ` instead of a postcode is a place of its own.
const DELIVERY_AREA = /^PLZ(?:\s*(?<postcode>\d{4,5})|\s+(?<country>[A-Z]{2})(?<part>(?:\s+[A-Z\d]{1,5}){0,2}))(?:,\s*(?<name>\p{L}[\p{L} .'-]*))?$/iu;
const FACILITY = /^(.+?),\s*PLZ\s*(\d{4,5})$/i;

/**
 * The place of a scan, without the word for a postcode: a facility and the
 * postcode after it ("Zustellbasis Beispielort, 8762"), or the delivery area's
 * postcode and country ("9873", "12345, Deutschland", "DE").
 */
export function austrianPostPlace(place: string): string {
  const given = place.replace(/\s+/g, ' ').trim();
  const facility = FACILITY.exec(given);
  if (facility) return `${facility[1]}, ${facility[2]}`;
  const area = DELIVERY_AREA.exec(given)?.groups;
  if (!area) return given;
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
