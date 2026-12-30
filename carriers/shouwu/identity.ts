import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { matchesRereadLocation } from '../../core/catalog/locationIdentity.js';
import { HANDOVER_WORDS } from '../../core/status/handover.js';
import { placeBefore, readPlace, uspsPlaceBefore, wholeWording, withoutOwnPlace, withoutPostcode, withoutRelayedLabel, withoutRelayedPlace, withoutRepeat, zipCodeApart } from './place.js';

const wording = (description: string) => description.replace(/\s+/g, ' ').trim().toLowerCase();

// A town and state alone, as a FedEx row's own words place a scan without a place.
const TOWN_AND_STATE = /^[A-Z][A-Z .'-]{0,40}, [A-Z]{2}$/;

/**
 * One scan, by its wording and place, or a place with a digit, as a postcode, or a town and state where the row was
 * stored without a place, or by its wording alone where the scan leaves out the recipient's town (`recipientTown` in
 * parser.ts). Shouwu's scans have no code.
 */
function sameScan(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const read = wording(incoming.description);
  const place = incoming.location.trim(), storedPlace = stored.location.trim();
  return read !== '' && (read === wording(stored.description) || read === wording(withoutRelayedPlace(stored.description.trim()))
    || read === wording(withoutRepeat(stored.description)) || read === wording(withoutRelayedLabel(stored.description))
    || read === wording(withoutOwnPlace(stored.description.trim(), storedPlace)))
    && (place === '' || place === storedPlace || withoutPostcode(place) === storedPlace || place === readPlace(storedPlace) || (storedPlace === '' && (/\d/.test(place) || TOWN_AND_STATE.test(place))));
}

/**
 * A USPS row stored with its place before its wording: a facility's under that place, a post office's, whose ZIP
 * code dropped its place, without one. The scan shows the wording alone, under the place with the ZIP code apart.
 */
function sameUspsScan(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const description = stored.description.trim();
  const place = uspsPlaceBefore(description);
  return place !== undefined && wording(incoming.description) === wording(description.slice(place.length + 2))
    && incoming.location.trim() === zipCodeApart(place) && stored.location.trim() === (/\d/.test(place) ? '' : place);
}

/** A row stored without a place in the line's words for its hand-over to the last mile, those of the round, as the scan now reads. */
function handedOver(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  return incoming.description === HANDOVER_WORDS && wording(stored.description) === 'shipment is out for delivery'
    && !incoming.location.trim() && !stored.location.trim();
}

/** A row stored with a place, a label or a cut sentence in its wording, as the scan now reads: its whole wording, under the town the wording named. */
function sameReadRow(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const place = stored.location.trim();
  const own = withoutRelayedLabel(withoutOwnPlace(wholeWording(stored.description), place));
  const read = placeBefore(own, place) ?? { description: own, location: place };
  return read.description !== stored.description.trim() && wording(incoming.description) === wording(read.description) && incoming.location.trim() === read.location;
}

// Earlier releases read each epoch as the scan's instant. It is the scan's wall
// clock read on Beijing time, so a scan abroad now shows that wall clock under
// its place's offset and takes over the row stored from it. A row stored with
// the country's code before its place, or an offset after it, is taken over by
// the place without it, and a FedEx row stored with its town and postcode before
// its wording by the wording without them. A row stored with its wording said twice is taken over by
// the wording said once, a relayed sentence stored between its country's code
// and Shouwu's label by the sentence alone, and a row stored with its own place, or
// a place under a code, before its wording by the wording alone. A row stored without the postcode of
// its place, or without the place a digit dropped, is taken over by the scan with it, and one stored in the line's words for
// its hand-over by the scan in the words it is shown in.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'shouwu', storedSources: ['shouwu'], requireProviderCode: false, matchEachScan: true,
  matches: (incoming, stored) => sameScan(incoming, stored) || sameUspsScan(incoming, stored) || sameReadRow(incoming, stored) || handedOver(incoming, stored)
    || matchesRereadLocation({ ...incoming, location: withoutPostcode(incoming.location.trim()) }, stored,
      (location) => (location === 'York' ? 'New York, NY' : readPlace(location))),
  relabelledFrom: 'Asia/Shanghai',
};
