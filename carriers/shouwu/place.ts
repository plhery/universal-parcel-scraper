import { usStateTimeZone, usZipState } from '../../core/time/index.js';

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

// A country's or an airport's code, which can stand before a wording for more than its place.
const PLACE_CODE = /^[A-Z]{2,3}$/;
const COUNTRY_CODE = /^[A-Z]{2}$/;

/**
 * A scan's wording without the place it opens with, when that is the scan's own place as the reply gives it: USPS's,
 * or a last mile's town, which Shouwu can put before a wording it first gave without, "SAMPLEVILLE, Arrived at sorting
 * center". A country's or an airport's code is `placeBefore`'s, and the town of a relayed FedEx row stays, as its state
 * and postcode go with it (`withoutRelayedPlace`).
 */
export function withoutOwnPlace(description: string, location: string): string {
  if (!location || PLACE_CODE.test(location) || !description.startsWith(`${location},`) || RELAYED_PLACE.test(description)) return description;
  const rest = description.slice(location.length + 1).trim();
  return /^\p{L}/u.test(rest) ? rest : description;
}

// The label Shouwu writes for a delivery before a last mile's own words: "签收,FR, Votre colis est livré …".
const DELIVERY_LABEL = /^签收, ?(?=\p{Script=Latin})/u;
// The sentence of the export release, whose start an agent's line loses.
const CUT_RELEASE = /^ms (?=and is en route to the airport$)/;
// An arrival or a departure whose template kept its placeholders, "region city", where the depot's name goes.
const EMPTY_DEPOT = /^(到达|离开)【地区 城市】$/;

/** A scan's wording without the delivery label before it, a depot's empty name or a sentence's lost start. */
export const wholeWording = (description: string): string => description.trim().replace(DELIVERY_LABEL, '')
  .replace(CUT_RELEASE, 'The shipment has cleared customs ').replace(EMPTY_DEPOT, '$1');

// The place a row's words open with, where the row is filed under a country, "Example,Your shipment has arrived at sorting
// center" under MX, or under a city's or an airport's code, "China-Example, parcel arrived at facility" under SZ.
const LAST_MILE_TOWN = /^(\p{Lu}[\p{L}\p{M} .'’-]{0,59}),(?=Your shipment (?:has|is)\b)/u;
const CHINESE_TOWN = /^(?:China-([A-Z][a-z]+)|([A-Z][a-z]+), China), (?=\p{L})/u;
const CHINA = /^Mainland China,? CN,? (?=\p{L})/u;
const CODE = /^([A-Z]{2,3}), (?=\p{L})/u;
const FILED_UNDER = /^(?:[A-Z]{2,3}|us)?$/;

/**
 * A row whose wording opens with its place, as it is read: the wording alone, under the town the wording names when the
 * row is filed under a code or under nothing. Null for a row without one, or with another place than its own.
 */
export function placeBefore(description: string, location: string): { description: string; location: string } | null {
  const filed = FILED_UNDER.test(location);
  const read = (before: RegExpExecArray, place: string) => ({ description: description.slice(before[0].length), location: place });
  const usps = filed ? uspsPlaceBefore(description) : undefined;
  if (usps) return { description: description.slice(usps.length + 2), location: zipCodeApart(usps) };
  const town = COUNTRY_CODE.test(location) ? LAST_MILE_TOWN.exec(description) : null;
  if (town) return read(town, `${town[1]!}, ${location}`);
  const chinese = CHINESE_TOWN.exec(description);
  if (chinese && filed) return read(chinese, `${(chinese[1] ?? chinese[2])!}, China`);
  const china = CHINA.exec(description);
  if (china) return read(china, location || 'China');
  const code = CODE.exec(description);
  // An airport's code can begin with the city's the row is filed under: SZX under SZ.
  return code && filed && location && code[1]!.startsWith(location) ? read(code, location) : null;
}

// A place with the offset of its scan's wall clock after it: a US last mile's town, state and postcode, the town or
// the postcode at times left out, or a country alone: "SAMPLE TOWN;NY;00000;-05:00", ";NY;-05:00", "US-05:00".
const OFFSET_PLACE = /^(?:([^;]{0,80});([A-Z]{2});(?:([^;]{0,12});)?|([A-Z]{2}))([+-]\d{2}:\d{2})$/;

/** A place written with an offset: as it is shown, the US state or the country it names, and that offset. */
export function offsetPlace(location: string): { shown: string; state?: string; country?: string; offset: string } | null {
  const [, town, state, postcode, country, offset] = OFFSET_PLACE.exec(location) ?? [];
  if (!offset) return null;
  if (country) return { shown: country, country, offset };
  const american = usStateTimeZone(state) !== null;
  return { shown: [town?.trim(), state, postcode?.trim(), american ? 'US' : ''].filter(Boolean).join(', '), ...(american ? { state } : {}), offset };
}

// A facility's name written twice: "SAMPLE TX LOGISTICS CENTER SAMPLE TX LOGISTICS CENTER". A town can be two like words.
const TWICE = /^((?:\S+ ){2,}\S+) \1$/;

// A place in the United States with its state first and its ZIP code last: "US,PA,Lebanon,17042". The state goes after the
// town, as a town that has a country's name, like Lebanon or Peru, would otherwise be read as that country.
const STATE_FIRST = /^(?:US, ?)?([A-Z]{2}), ?(\p{L}[\p{L}\p{M} .'’-]{0,59}), ?(\d{5}(?:-\d{4})?)$/u;
function townFirst(location: string): string {
  const [, state, town, zip] = STATE_FIRST.exec(location) ?? [];
  return state && usZipState(zip) === state ? `${town}, ${state}, ${zip}` : location;
}

/** A row's place as it is read: without the offset after it, the country's code it opens with or its repeated name, a town before its state. */
export const readPlace = (location: string): string => offsetPlace(location)?.shown ?? withoutCountryCode(townFirst(location)).replace(TWICE, '$1');

/** A post office's place without its ZIP code: its town and state. */
export const withoutZipCode = (location: string): string => POST_OFFICE.exec(location)?.[1] ?? location;

/** A post office's place with its ZIP code as a part of its own, "SAMPLE TOWN, MI, 00000", which places it by its town. */
export const zipCodeApart = (location: string): string => location.replace(POST_OFFICE, '$1, $2');

// A last mile's sentence as Shouwu relays it, between the country's code and its own Chinese label, or
// "null" where it has none: "FR, Votre envoi a été distribué.,签收成功". The code is the scan's place.
const RELAYED_LABEL = /^[A-Z]{2}, (.+?\S),(?:null|[^,]*\p{Script=Han}[^,]*)$/u;

// The label after a sentence that no code opens: "In transit, it's progressing through post network ,运输途中". Only
// the labels seen there, as other Chinese after a comma can name a place.
const LABEL_AFTER = /^([^\p{Script=Han}]*[^\p{Script=Han}\s,]) ?,(?:运输途中|签收成功)$/u;

/** A relayed last mile's sentence without Shouwu's label after it, where no country's code opens it. */
export const withoutLabelAfter = (description: string): string => LABEL_AFTER.exec(description.trim())?.[1] ?? description;

/** A relayed last mile's sentence without the country's code before it and Shouwu's label after it. */
export function withoutRelayedLabel(description: string): string {
  return RELAYED_LABEL.exec(description.trim())?.[1] ?? withoutLabelAfter(description);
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
