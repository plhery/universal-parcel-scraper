import { trackingLanguageStage } from '../../core/status/language.js';
import { countryCode, countryTimeZone } from '../../core/time/index.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';

// Juxi Express's own rows, at its warehouses in China and with no place, are on Beijing's clock.
const HOME = new Set(['CN', 'HK', 'MO']);
const WORDING_KEY = (value: string) => value.trim().replace(/\s+/g, ' ').replace(/[.!]$/, '').toLowerCase();
// Juxi names its own places abroad by two codes, the region's and the country's.
const OWN_PLACE = /^[A-Z]{2}, [A-Z]{2}$/;

/**
 * The clock of a scan abroad that Juxi Express relays from the carrier delivering the parcel. Juxi
 * gives it at the facility's wall clock, and 17TRACK and ParcelsApp put Beijing's clock on it: a copy
 * of USPS's departure from a Chicago distribution center came ten hours before USPS's own acceptance
 * there, and on Chicago's clock 21 minutes before USPS's departure. Delivery rounds in Britain,
 * France and Florida came at night on Beijing's clock, and in the morning on their place's.
 *
 * The zone of the town, state or province its place names, or of the country when that keeps one
 * clock; null keeps its wall clock in a country of several. A delivery with no place is the
 * delivering carrier's too, as Juxi delivers nothing abroad, and takes the destination's clock: on
 * Beijing's, Swiss Post's delivery came seven hours before its arrival at the delivery point.
 * Undefined for Juxi's own rows: in China, with no place, with a place that only repeats the wording
 * ("Customs clearance in progress"), with a place Juxi names by a region's and a country's codes, or
 * with one the gazetteer does not find. Juxi's order and station rows at a US station name it so,
 * and on the state's clock a station's receipt and departure came hours after the check that
 * first returned them; on Beijing's they came before it.
 */
export function juxiExpressAbroadZone(location: string, wording: string, destination: string | null): string | null | undefined {
  const bound = countryCode(destination);
  if (!location.trim() && bound && !HOME.has(bound) && trackingLanguageStage(wording) === 'delivered') return countryTimeZone(bound);
  if (!location.trim() || WORDING_KEY(location) === WORDING_KEY(wording) || OWN_PLACE.test(location.trim())) return undefined;
  const found = locatePlace(location, { countries: bound ? [bound] : [], carriers: ['juxi-express'] });
  if (!found || HOME.has(found.country)) return undefined;
  return found.precision === 'country' && !found.region ? countryTimeZone(found.country) : placeTimeZone(found);
}
