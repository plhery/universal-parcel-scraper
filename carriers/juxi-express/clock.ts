import { trackingLanguageStage } from '../../core/status/language.js';
import { countryCode, countryTimeZone } from '../../core/time/index.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';
import { kennedyCustomsInUtc } from '../ock-cn/clock.js';

// Juxi Express's own rows, at its warehouses in China and with no place, are on Beijing's clock.
const HOME = new Set(['CN', 'HK', 'MO']);
const WORDING_KEY = (value: string) => value.trim().replace(/\s+/g, ' ').replace(/[.!]$/, '').toLowerCase();
// Juxi names its own places abroad by two codes, the region's and the country's.
const OWN_PLACE = /^[A-Z]{2}, [A-Z]{2}$/;
// The delivering carrier's rows Juxi relays without a place: GOFO's announcement of the parcel and the loading of the
// truck that leaves its hub, and another's scans at the sorting centre and on the road to the door.
const PARTNER_PLACELESS = new Set([
  'your package is being prepared by the sender and will be handed over to us soon', 'loaded on vehicle',
  'shipment arrived to sorting centre / shipment in the sorting centre', 'the package is in transit',
]);
// Juxi delivers nothing abroad, so the round and the delivery there are the delivering carrier's.
const DOORSTEP = new Set<unknown>(['out_for_delivery', 'delivered']);
// Juxi's own milestones at the destination's airport and customs, up to its hand-over. It places them by the country's
// code alone ("US"), and writes them on Beijing's clock, as the same arrival at Amsterdam's airport: read on New York's,
// two flights from Shanghai landed 28 hours after their take-off; on Beijing's, 15.
const OWN_MILESTONES = new Set([
  "The goods have arrived at the destination country's airport", 'Arrived at destination airport',
  'Flight arrived, pallet breakdown in progress', 'Picked up at destination airport',
  'Customs clearance in progress', 'Customs released', 'Handed over to last-mile carrier',
].map(WORDING_KEY));

// A flight's schedule, which Juxi files under the airport's codes, the destination's included, on Beijing's clock:
// on Toronto's, an estimated arrival came hours after the check that first returned it. A provider's Spanish too.
const SCHEDULE = /^(?:estimated time of (?:arrival|departure)|hora estimada de (?:llegada|salida))/i;

// The Chinese copy Juxi writes after a row it keys in itself: "Out for Delivery(中文:Out for Delivery)".
const ECHO = /[(（]中文[:：]/u;
// A US place as a delivering carrier's own feed writes it: a town, a state's code and a ZIP code ("St Paul, MN 55114").
const FEED_PLACE = /,\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?$/;
// UniUni's feed: "Parcel has been delivered" at a town, a state, for some a ZIP code, and the country, joined by bare commas
// ("Bellflower,CA,US", "Bellflower,CA,90706,US").
const UNIUNI_PLACE = /^[^,]+,[A-Z]{2}(?:,\d{5})?,US$/;
const UNIUNI_WORDING = /^parcel\s/i;
// A Royal Mail office as its scans are placed, whose locality the gazetteer may not know ("GB SAMPLE DO").
const BRITISH_OFFICE = /^GB\s+\p{L}/u;

/**
 * Which rows of a Juxi Express history are the delivering carrier's own feed, which 17TRACK relays
 * at their instant under its +08:00 instead of at the facility's wall clock. A history relays that
 * feed when a row without Juxi's Chinese copy places itself by a town, a state's code and a ZIP code;
 * its rows without the copy are then the feed's. Juxi keys in the rows that carry the copy at the
 * facility's wall clock. One parcel carried both copies of a scan at Arlington Heights, the bare one
 * fourteen hours after the other on its digits: on Beijing's clock they meet to the second, and on
 * Chicago's the bare one came seven hours after the check that first returned it. On another, USPS's
 * own rows put the round in Bethlehem at 7 pm and the pickup at the post office after the check
 * that returned it; on Beijing's the round came at 6 am and the pickup that afternoon.
 *
 * UniUni's rows are told one by one, by how it words and places them: on California's clock a delivery
 * came hours after the check that first returned it, and a round left at a quarter to eleven at night;
 * on Beijing's both fell in the afternoon and the morning.
 */
export function juxiExpressFeedRows(rows: readonly { location: string; wording: string }[]): boolean[] {
  const bare = rows.map(({ wording }) => !ECHO.test(wording));
  const feed = rows.some(({ location }, index) => bare[index] && FEED_PLACE.test(location.trim()));
  return rows.map(({ location, wording }, index) => bare[index]!
    && (feed || (UNIUNI_PLACE.test(location.trim()) && UNIUNI_WORDING.test(wording.trim()))));
}

/**
 * The clock of a scan abroad that Juxi Express relays from the carrier delivering the parcel. Juxi
 * gives it at the facility's wall clock, and 17TRACK puts Beijing's clock on it: a copy
 * of USPS's departure from a Chicago distribution center came ten hours before USPS's own acceptance
 * there, and on Chicago's clock 21 minutes before USPS's departure. Delivery rounds in Britain,
 * France and Florida came at night on Beijing's clock, and in the morning on their place's.
 *
 * The zone of the town, state or province its place names, or of the country when that keeps one
 * clock; null keeps its wall clock in a country of several. A round or a delivery with no place, or
 * at one the gazetteer does not find, is the delivering carrier's too (`DOORSTEP`) and takes the
 * destination's clock: on Beijing's, Swiss Post's delivery came seven hours before its arrival at
 * the delivery point, and a morning round in Vienna would leave after midnight. So are its scan at
 * the sorting centre before the round (`PARTNER_PLACELESS`) and its announcement of the parcel,
 * "will be handed over to us soon": GOFO's own tracker dates
 * it seven hours after Beijing's reading of the copy, at the same wall clock in Italy. So is its
 * "Loaded on Vehicle": on Beijing's clock the truck was loaded before the parcel came to the hub.
 * Undefined for Juxi's own rows: in China, with no place, with a place that only repeats the wording
 * ("Customs clearance in progress"), with a place Juxi names by a region's and a country's codes, at
 * the destination's airport, customs or hand-over with the country's code alone (`OWN_MILESTONES`),
 * a flight's schedule (`SCHEDULE`), or another scan at a place
 * the gazetteer does not find, except a Royal Mail office under "GB": on Beijing's clock its round
 * would leave before midnight and deliver before three in the morning. Juxi's order and station rows at a US station name it so,
 * and on the state's clock a station's receipt and departure came hours after the check that
 * first returned them; on Beijing's they came before it. The customs row at Kennedy, on the line to
 * Canada, is on UTC (`kennedyCustomsInUtc`).
 */
export function juxiExpressAbroadZone(location: string, wording: string, destination: string | null): string | null | undefined {
  if (kennedyCustomsInUtc(wording, location)) return 'UTC';
  const bound = countryCode(destination);
  const abroad = bound && !HOME.has(bound) ? bound : null;
  const doorstep = abroad && DOORSTEP.has(trackingLanguageStage(wording));
  if (!location.trim() && abroad && (doorstep || PARTNER_PLACELESS.has(WORDING_KEY(wording)))) return countryTimeZone(abroad);
  if (!location.trim() || SCHEDULE.test(wording.trim()) || WORDING_KEY(location) === WORDING_KEY(wording) || OWN_PLACE.test(location.trim())
    || (/^[A-Z]{2}$/.test(location.trim()) && OWN_MILESTONES.has(WORDING_KEY(wording)))) return undefined;
  const found = locatePlace(location, { countries: bound ? [bound] : [], carriers: ['juxi-express'] });
  if (!found && BRITISH_OFFICE.test(location.trim())) return countryTimeZone('GB');
  if (!found && doorstep && !FEED_PLACE.test(location.trim())) return countryTimeZone(abroad);
  if (!found || HOME.has(found.country)) return undefined;
  return found.precision === 'country' && !found.region ? countryTimeZone(found.country) : placeTimeZone(found);
}
