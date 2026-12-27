import { usStateTimeZone } from '../../core/time/index.js';
import { ambiguousAddressCodes, countryName, trackingPlace } from '../../places/trackingLocation.js';

/**
 * A name that reads as a place, or ''. Codes, ambiguous capitals-only names
 * and the module's carrier names are none.
 */
export function placeName(value: string, carriers: ReadonlySet<string>): string {
  const place = value.trim();
  // An explicit numbered city district is a place even in uppercase. Keep
  // arbitrary numbers and facility codes excluded from the general rule.
  const arrondissement = /^(?:Paris (?:[1-9]|1\d|20)|Lyon [1-9]|Marseille (?:[1-9]|1[0-6]))(?:er|e|eme|ème) arrondissement$/i.test(place);
  const letters = place.match(/\p{L}/gu)?.length ?? 0;
  if (letters < 3 || (!arrondissement && (!/^\p{L}[\p{L}\p{M} .'’-]*$/u.test(place)
    || (/\p{Lu}/u.test(place) && !/\p{Ll}/u.test(place)))) || carriers.has(place.toLocaleLowerCase('en-US'))) {
    return '';
  }
  return place;
}

/** The country a name or code alone names, with a code a state shares ("CA") written out, or ''. */
function countryLabel(value: string): string {
  const { country, place } = trackingPlace(value);
  if (!country || place) return '';
  return ambiguousAddressCodes.has(value.trim()) ? countryName(country, 'en') : value.trim();
}

/**
 * A town's name, or ''. Beside its country or its state, a town in capitals
 * counts too, with five letters or more or several words.
 */
function townName(name: string, carriers: ReadonlySet<string>, qualified: boolean): string {
  const letters = name.match(/\p{L}/gu)?.length ?? 0;
  const capitals = qualified && /^\p{Lu}[\p{Lu}\p{M} .'’-]*$/u.test(name)
    && (letters >= 5 || (letters >= 3 && /\s/u.test(name))) && !carriers.has(name.toLocaleLowerCase('en-US'));
  return capitals ? name : placeName(name, carriers);
}

// A town in the United States with its state and ZIP code, as USPS writes one: "Example City, CA 00000".
const US_TOWN = /^([^,]+),\s*([A-Z]{2})\s+(\d{5})$/u;
// A town with its state alone, as on scans in Brazil and Australia: "Guarulhos,SP", "CLINTON, QLD".
const STATE_TOWN = /^([^,]+),\s*([A-Z]{2,3})$/u;
const STATES = new Set(['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS',
  'SC', 'SE', 'SP', 'TO', 'ACT', 'NSW', 'NT', 'QLD', 'SA', 'TAS', 'VIC', 'WA']);
// A country, a town and its region, as on scans in China and Israel: "China,金华市,浙江省", the region's postcode left out.
const REGION_TOWN = /^([^,]+),([^,]+),([^,]+?)(?:\s+\d{4,7})?$/u;

// An office of a post by its country and its postcode, "CN 101000", or its UPU code, "CN CNCANA", on the scans Cainiao
// relays in Russian Post's words.
const POST_OFFICE = /^([A-Z]{2}) (?:(\d{6})|(\1[A-Z]{3}[A-Z0-9]))$/u;

/**
 * The place of a bracket, or ''. A post's office is its postcode and country, or its UPU code alone. A town can follow its country, "[USA,Example City]",
 * and keeps a trailing postcode, "[Example Town 00000]". Cainiao writes the scan's town
 * in that bracket, so a town in capitals counts alone too ("[EXAMPLE CITY]"), with five
 * letters or more or several words. A town in the United States
 * can come with its state and ZIP code, "[Example City, CA 00000]". A town with a state's
 * code alone, "[Guarulhos,SP]", keeps it, and a town can stand between its country and its
 * region, "[China,金华市,浙江省]". A country alone
 * is the place too, "[ES]" or "[Spain 00000]", with the postcode put first so the
 * country stays last.
 */
function bracketPlace(value: string, carriers: ReadonlySet<string>): string {
  if (/^(?:CUSTOMS|CLEARANCE|TRANSIT|DELIVERY|WAREHOUSE|SORTING|EXPORT|IMPORT)$/i.test(value.trim())) return '';
  const [, land = '', index = '', office = ''] = POST_OFFICE.exec(value.trim()) ?? [];
  if (land && countryLabel(land)) return index ? `${index}, ${land}` : office;
  const us = US_TOWN.exec(value.trim());
  if (us && usStateTimeZone(us[2])) {
    const town = townName(us[1]!.trim(), carriers, true);
    return town ? `${town}, ${us[2]} ${us[3]}` : '';
  }
  const [, stateTown = '', state = ''] = STATE_TOWN.exec(value.trim()) ?? [];
  const inState = STATES.has(state) ? townName(stateTown.trim(), carriers, true) : '';
  if (inState) return `${inState}, ${state}`;
  const [, of = '', regionTown = '', region = ''] = REGION_TOWN.exec(value.trim()) ?? [];
  if (region) {
    const parts = [townName(regionTown.trim(), carriers, true), townName(region.trim(), carriers, true), countryLabel(of)];
    return parts.every(Boolean) ? [...new Set(parts)].join(', ') : '';
  }
  const [, head = '', rest] = /^([^,]+)(?:,([^,]+))?$/u.exec(value) ?? [];
  const country = rest === undefined ? '' : countryLabel(head);
  if (rest !== undefined && !country) return '';
  const [, name = '', postcode] = /^(.*?)(?:\s+(\d{4,5}))?$/u.exec((rest ?? head).trim())!;
  const alone = country ? '' : countryLabel(name);
  if (alone) return postcode ? `${postcode}, ${alone}` : alone;
  const town = townName(name, carriers, true);
  const place = town && postcode ? `${town} ${postcode}` : town;
  return place && country ? `${place}, ${country}` : place;
}

// The site's record written whole where its town belongs, on arrivals at Brazil's delivery centres:
// "[{facilityCode=SP-R-D000, province=SP, city=São Paulo, facilityname=SPRD000}] Arrived at local delivery center".
const SITE_RECORD = /^\s*\[\{([^[\]{}]{1,300})\}\]\s*(\S[\s\S]*)$/;

/** The town and state a site's record names, or ''. */
function recordPlace(record: string): string {
  const field = (name: string) => new RegExp(`(?:^|,)\\s*${name}=([^,=]{1,80})(?=,|$)`).exec(record)?.[1]!.trim() ?? '';
  const town = placeName(field('city'), new Set());
  const state = field('province');
  return town && /^[A-Z]{2}$/.test(state) ? `${town}, ${state}` : town;
}

/**
 * Cainiao's global feed has no place field: it writes a scan's town in front
 * of its standard wording, "[Bordeaux] Out for delivery", in every language,
 * sometimes after its country, "[USA,Example City]", or its country alone, "[ES]".
 * A bracket that reads as a place becomes the location and the wording keeps the rest;
 * `original` is then the wording as Cainiao wrote it. A bracket with no letter or digit is
 * the town left unfilled, "[{}] Departed from sorting center": the wording keeps the rest
 * and the scan has no place. A bracket can hold the site's whole record instead of its town.
 */
export function placedWording(wording: string, carriers: ReadonlySet<string>): { description: string; location: string; original?: string } {
  const site = SITE_RECORD.exec(wording);
  if (site) return { description: site[2]!.trim(), location: recordPlace(site[1]!), original: wording };
  const match = /^\s*\[([^[\]]{0,80})\]\s*(\S[\s\S]*)$/.exec(wording);
  if (match && !/[\p{L}\p{N}]/u.test(match[1]!)) return { description: match[2]!.trim(), location: '', original: wording };
  const place = match ? bracketPlace(match[1]!, carriers) : '';
  return place ? { description: match![2]!.trim(), location: place, original: wording } : { description: wording, location: '' };
}
