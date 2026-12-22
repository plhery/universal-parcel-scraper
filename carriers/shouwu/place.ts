// The country's code a facility's name can open with, as in "CN,SAMPLE Sort Facility", or the
// empty one before a last mile's town, as in ",SAMPLE TOWN".
const COUNTRY_PREFIX = /^(?:[A-Z]{2})?,(?=\p{L})/u;
// The town, state, country and postcode FedEx's rows open with, as Shouwu relays them:
// "SAMPLE TOWN, CA, US, 00000, Arrived at FedEx location". The postcode has a digit.
const RELAYED_PLACE = /^(\p{L}[\p{L}\p{M} .'’-]{0,59}), ([A-Z]{2}), [A-Z]{2}, (?:((?=[A-Z\d -]*\d)[A-Z\d][A-Z\d -]{1,8}[A-Z\d]), )?(?=\p{L})/u;
// A postcode as the last part of a scan's place.
const POSTCODE_PART = /, (?=[A-Z\d -]*\d)[A-Z\d][A-Z\d -]{1,8}[A-Z\d]$/;

/** A scan's place without the country's code it opens with: the facility's or the town's name. */
export function withoutCountryCode(location: string): string {
  return location.replace(COUNTRY_PREFIX, '');
}

/** A scan's wording without the town, state, country and postcode a relayed FedEx row opens with. */
export function withoutRelayedPlace(description: string): string {
  return description.replace(RELAYED_PLACE, '');
}

/**
 * A scan's place with the postcode a relayed FedEx row gives after the same town, "TX,SAMPLE TOWN, 00000", or the
 * row's own town, state and postcode where the scan has no place.
 */
export function withRelayedPostcode(location: string, description: string): string {
  const [, town, state, postcode] = RELAYED_PLACE.exec(description) ?? [];
  if (!town) return location;
  if (!location) return [town, state, postcode].filter(Boolean).join(', ');
  return postcode && location.toLowerCase().includes(town.toLowerCase()) && !location.includes(postcode) ? `${location}, ${postcode}` : location;
}

/** A scan's place without the postcode it ends with. */
export const withoutPostcode = (location: string): string => location.replace(POSTCODE_PART, '');

// USPS's place, which the line into the United States gives as the scan's place and again before USPS's wording: a
// facility named by its town and state, "SAMPLE TOWN MI DISTRIBUTION CENTER, Arrived at USPS Facility", or a post
// office's town, state and ZIP code, "SAMPLE TOWN, MI 00000, Arrived at USPS Facility".
const USPS_PLACE_BEFORE = /^([A-Z][A-Z .'-]{0,40}(?: [A-Z]{2} [A-Z][A-Z &-]{1,60}|, [A-Z]{2} \d{5}(?:-\d{4})?)), (?=\S)/;
const POST_OFFICE = /^([A-Z][A-Z .'-]{0,40}, [A-Z]{2}) (\d{5}(?:-\d{4})?)$/;

/** The USPS place a scan's wording opens with, if any. */
export const uspsPlaceBefore = (description: string): string | undefined => USPS_PLACE_BEFORE.exec(description)?.[1];

/** A scan's wording without the USPS place it opens with, when that is the scan's own place as the reply gives it. */
export function withoutUspsPlace(description: string, location: string): string {
  const place = uspsPlaceBefore(description);
  return place !== undefined && place === location ? description.slice(place.length + 2) : description;
}

/** A post office's place without its ZIP code: its town and state. */
export const withoutZipCode = (location: string): string => POST_OFFICE.exec(location)?.[1] ?? location;

/** A post office's place with its ZIP code as a part of its own, "SAMPLE TOWN, MI, 00000", which places it by its town. */
export const zipCodeApart = (location: string): string => location.replace(POST_OFFICE, '$1, $2');

// A last mile's sentence as Shouwu relays it, between the country's code and its own Chinese label, or
// "null" where it has none: "FR, Votre envoi a été distribué.,签收成功". The code is the scan's place.
const RELAYED_LABEL = /^[A-Z]{2}, (.+?\S),(?:null|[^,]*\p{Script=Han}[^,]*)$/u;

/** A relayed last mile's sentence without the country's code before it and Shouwu's label after it. */
export function withoutRelayedLabel(description: string): string {
  return RELAYED_LABEL.exec(description.trim())?.[1] ?? description;
}

// The last mile's note after a scan, which can repeat it: "Delivery failed, Carrier note: Delivery failed".
const REPEATING_NOTE = /^(.+), Carrier note: (.+)$/;

/**
 * A scan's wording said once: a line's milestone title followed by the same words as its description, as
 * "Out for delivery Out for delivery", or a scan whose last mile's note repeats it.
 */
export function withoutRepeat(description: string): string {
  const words = description.replace(/\s+/g, ' ').trim();
  const half = (words.length - 1) / 2;
  if (half > 0 && Number.isInteger(half) && words[half] === ' ' && words.slice(0, half) === words.slice(half + 1)) return words.slice(0, half);
  const note = REPEATING_NOTE.exec(words);
  return note && note[1] === note[2] ? note[1]! : description;
}
