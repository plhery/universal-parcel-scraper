import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { uspsPlace, uspsPostOffice } from './postOffice.js';

/**
 * A scan's wording without what USPS rewrites as the parcel moves on: the
 * delivery window of an out-for-delivery scan, and the newest place-less
 * transit step's "Arriving On Time" or "Arriving Late", which reads "In Transit
 * to Next Facility" once a later step comes.
 */
function lastingWording(description: string): string {
  const wording = description.replace(/\s+/g, ' ').trim().toLowerCase();
  if (/^out for delivery\b/.test(wording)) return 'out for delivery';
  if (/^in transit(?:, arriving (?:on time|late)| to next facility)$/.test(wording)) return 'in transit';
  return wording;
}

/**
 * USPS's airline scans as ePost Global relays them, in the event codes' words (AP and AT), where
 * USPS's tracking says "Arrived" and "Departed" at the same minute in the same city.
 */
const RELAYED: ReadonlyMap<string, string> = new Map([
  ['accepted by origin airline carrier', 'arrived'],
  ['origin airline carrier departed/uplift', 'departed'],
]);

/** A place's city: ePost Global names the country by its code, USPS by its name. */
const city = (location: string): string => location.split(',')[0]!.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * One place, or one of the two without its ZIP: "WASHINGTON, DC" and "WASHINGTON, DC 20212". A row stored with the
 * post office's address and hours as its place is at the office's town, and one with a mail bag's number at its city.
 */
function samePlace(incoming: string, stored: string): boolean {
  const [shown, saved] = [incoming, stored].map(place => uspsPostOffice(place.trim())?.location ?? uspsPlace(place.trim())) as [string, string];
  const withoutZip = (place: string) => place.replace(/ \d{5}(?:-\d{4})?(?=,|$)/, '');
  return shown === saved || withoutZip(shown) === saved || shown === withoutZip(saved);
}

// A scan takes over the row stored in its earlier wording at its instant and place, or ePost
// Global's copy of it for a parcel ePost handed over. A delivery's sentence ("Delivered, In/At
// Mailbox") takes over a row that says "Delivered" alone. A place-less scan is dated on a deduced zone
// that a later scan can change: it takes over the row showing its wall clock under another offset.
// USPS re-dates a facility's departure up to a day on, after listing it, and then lists only the
// new time: it moved one ten and a half hours on.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'usps', storedSources: ['usps', 'epost-global'], requireProviderCode: false,
  matchEachScan: true,
  matches: (incoming, stored) => {
    const [shown, saved] = [lastingWording(incoming.description), lastingWording(stored.description)];
    if (shown === '') return false;
    if (shown === saved || (incoming.stage === 'delivered' && saved === 'delivered')) return samePlace(incoming.location, stored.location);
    return (RELAYED.get(shown) === saved || RELAYED.get(saved) === shown)
      && city(incoming.location) !== '' && city(incoming.location) === city(stored.location);
  },
  matchWallClock: true,
  redatedScans: { withinHours: 24, scan: scan => /^departed\b/.test(lastingWording(scan.description)) },
};
