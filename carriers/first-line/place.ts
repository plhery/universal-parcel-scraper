// A US partner's place as the tracker relays GOFO's: its hub's "Town, ST", then the town again and the state,
// "Melrose Park, IL, Melrose Park IL", or the state alone, "Melrose Park, IL IL".
const REPEATED_TOWN = /^(\S[^,]{0,80}), ([A-Z]{2})(?:,? \1)? \2$/;
// A USPS office's ZIP between the state and the state said again: "SAMPLE TOWN, MI 00000 MI".
const ZIP_BEFORE_STATE = /^(\S[^,]{0,80}, ([A-Z]{2})) (\d{5}(?:-\d{4})?) \2$/;
// The postcode a place ends with: "SAMPLE TOWN FL 00000".
const LAST_POSTCODE = /^(.*\S)\s+(\d{4,6}(?:-\d{4})?)$/s;
const POSTCODE_PART = /, \d{4,6}(?:-\d{4})?$/;
// The processing centre an arrival names after Liège's airport, not Saint Lucia, whose clock is five hours behind.
const OWN_CENTRE = 'LC';
// What the tracker writes for the line's own warehouse in place of its town.
const OWN_WAREHOUSE = /^company$/i;
// The number of one of La Poste's sites, which its rows can carry in place of the town.
const SITE_NUMBER = /^\d{6}$/;

/** A place as the tracker writes it, a US town and state named once and a postcode as a part of its own after them; empty for its own centre's code, its own warehouse and a site's number. */
export function firstLinePlace(location: string): string {
  const place = location.trim();
  if (place === OWN_CENTRE || OWN_WAREHOUSE.test(place) || SITE_NUMBER.test(place)) return '';
  const zip = ZIP_BEFORE_STATE.exec(place);
  if (zip) return `${zip[1]}, ${zip[3]}`;
  if (POSTCODE_PART.test(place)) return place;
  const [, town = place, postcode] = LAST_POSTCODE.exec(place) ?? [];
  return [town.replace(REPEATED_TOWN, '$1, $2'), postcode].filter(Boolean).join(', ');
}

/** The place without its postcode. */
export const firstLineTown = (location: string): string => firstLinePlace(location).replace(POSTCODE_PART, '');
