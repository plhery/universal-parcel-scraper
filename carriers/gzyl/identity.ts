import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesDroppedLocation, matchesRereadLocation } from '../../core/catalog/locationIdentity.js';
import { hualeiPlace, hualeiScanText, hualeiShownPlace, hualeiWording } from './text.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');

// A row stored at a word the tracker prints for no place, such as "SYSTEM", is taken over by the
// same wording without it, whatever stage the tenant's map has given that wording since. So is a
// row stored with its place written again at the head of its wording, by that wording without it.
function placeless(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const wording = normalized(incoming.description);
  if (!wording || !stored.location.trim()) return false;
  const headless = normalized(hualeiWording(stored.description, stored.location));
  const place = hualeiPlace(stored.location);
  if (!place && !incoming.location.trim()) return wording === normalized(stored.description) || wording === headless;
  return wording === headless && headless !== normalized(stored.description) && normalized(incoming.location) === normalized(place);
}

/**
 * Whether a row is stored with text the shared client now reads otherwise, such as a space GBK lost as
 * `?`, and the incoming scan is that reading at the same place.
 */
export function matchesRereadText(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const reread = normalized(hualeiScanText(stored.description));
  return reread !== normalized(stored.description) && reread === normalized(incoming.description)
    && normalized(incoming.location) === normalized(hualeiPlace(stored.location));
}

/**
 * Whether a row is stored worded with a mark alone, such as ".", and the incoming scan is the row the
 * shared client now reads in its place: its place as the wording, at no place.
 */
export function matchesWordless(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const place = normalized(hualeiPlace(stored.location));
  return Boolean(stored.description.trim()) && !hualeiScanText(stored.description) && Boolean(place)
    && !incoming.location.trim() && normalized(incoming.description) === place;
}

// A nine-digit US postcode leaves its dash in the scan text.
const placeParts = (location: string): string => hualeiPlace(location).split(/[,，]/).map((part) => normalized(part).replace(/\s+-$/, ''))
  .filter((part) => /[\p{L}\p{N}]/u.test(part)).join(' ');

/**
 * Whether a row is stored without the postcode or the signatory the incoming scan names in its wording or
 * its place: the same scan text at the same town.
 */
export function matchesNamedDetails(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const wording = normalized(hualeiScanText(incoming.description));
  return wording !== '' && wording === normalized(stored.description) && placeParts(incoming.location) === placeParts(stored.location)
    && (wording !== normalized(incoming.description) || normalized(incoming.location) !== normalized(stored.location));
}

/**
 * A tenant's rows as the shared client rereads them: a row stored without the postcode or the signatory
 * its wording or its place names, or with that postcode beside its town, takes the scan as it is shown,
 * and so does a row stored at "SYSTEM" or with its place repeated at the head of its wording, or with a
 * space GBK lost, or worded ".".
 */
export function hualeiIdentityPolicy(sourceCarrierId: string): SameInstantIdentityPolicy {
  return {
    sourceCarrierId, storedSources: [sourceCarrierId], requireProviderCode: false,
    matchEachScan: true,
    matches: (incoming, stored) => matchesRereadLocation(incoming, stored, hualeiShownPlace) || matchesNamedDetails(incoming, stored)
      || matchesDroppedLocation(incoming, stored, (location) => !hualeiPlace(location)) || placeless(incoming, stored)
      || matchesRereadText(incoming, stored) || matchesWordless(incoming, stored),
  };
}

/**
 * The same for a tenant whose rows copied from the delivery carrier were once read on the platform's clock: a row
 * takes over the stored one showing its wall clock under another offset, at its place in its words.
 */
export const hualeiReclockedPolicy = (sourceCarrierId: string): SameInstantIdentityPolicy =>
  ({ ...hualeiIdentityPolicy(sourceCarrierId), matchWallClock: true });

export const sameInstantIdentityPolicy = hualeiIdentityPolicy('gzyl');
