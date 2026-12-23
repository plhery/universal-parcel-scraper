import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesRereadLocation } from '../../core/catalog/locationIdentity.js';
import { translatedScanPolicy } from '../../core/status/english.js';
import { shownHandoff, speedpakEnglish } from './status.js';
import { DESTINATION_ARRIVAL, speedpakPlace, withoutRoutingPrefix } from './wording.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');

// A hand-off line stored with a USPS routing barcode, which opens with the
// recipient's ZIP code, takes the wording without it in place. Only that trim
// is matched: the instant, the place and the rest of the wording are unchanged.
function trimmedRouting(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const wording = normalized(incoming.description);
  const trimmed = withoutRoutingPrefix(stored.description);
  return wording !== '' && trimmed !== stored.description && wording === normalized(trimmed)
    && normalized(incoming.location) === normalized(stored.location);
}

// A hand-off line stored in SpeedPAK's words, with its reference or without, takes the line as shown, in place.
function reworded(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const wording = normalized(incoming.description);
  const shown = shownHandoff(withoutRoutingPrefix(stored.description));
  return wording !== '' && shown !== withoutRoutingPrefix(stored.description) && wording === normalized(shown)
    && normalized(incoming.location) === normalized(stored.location);
}

const COUNTRY = /^[A-Z]{2}$/;

// A row stored with a country's code and the destination country as its place takes the code alone. An arrival in the
// country of destination stored in the country the parcel left takes the destination's code.
const reread = (location: string, incoming: SameInstantScan) => {
  if (DESTINATION_ARRIVAL.test(incoming.description) && COUNTRY.test(location) && COUNTRY.test(incoming.location)) return incoming.location;
  const fields = /^([^,]+), ([^,]+)$/.exec(location);
  return fields ? speedpakPlace(fields[1]!, fields[2]!) : location;
};

// A row stored in SpeedPAK's Chinese takes the English the adapter now shows.
const translated = translatedScanPolicy('speedpak', speedpakEnglish);

export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'speedpak', storedSources: ['speedpak'], requireProviderCode: false,
  // A partner's scan once read at its wall clock as UTC takes over its row on its country's clock.
  matchEachScan: true, relabelledFrom: 'UTC',
  matches: (incoming, stored) => trimmedRouting(incoming, stored) || reworded(incoming, stored)
    || matchesRereadLocation(incoming, stored, (location) => reread(location, incoming))
    || translated.matches!(incoming, stored),
};
