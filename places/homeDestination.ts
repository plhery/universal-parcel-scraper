/**
 * The destination of a parcel whose carrier delivers in one country and never names it. A carrier is listed once its
 * parcels were checked: none of them left the country. Those that take parcels abroad under the same numbers have no
 * destination here, however rarely they do: Deppon to Hong Kong and Taiwan, GLS Hungary to its neighbours, Blue Dart to
 * Nepal, Bhutan and Bangladesh, Econt to Greece and Romania. PTT's reader sets its own, for its numbers within Turkey.
 */
import type { CarrierResult } from '../core/result/index.js';
import { locatePlace, placesForEvents } from './index.js';

const DELIVERS_IN = new Map([
  ['andreani', 'AR'],
  ['ekart', 'IN'],
  ['intelcom', 'CA'],
  // J&T Express's tracker for Indonesia: its other countries have trackers and catalog entries of their own.
  ['j-and-t', 'ID'],
  ['spx-th', 'TH'],
  ['sto', 'CN'],
  ['straightship', 'CA'],
  ['total-express', 'BR'],
  ['yunda', 'CN'],
  ['zto', 'CN'],
]);

// A transit warehouse that signed for the parcel sends it on with another carrier: its trip doesn't end in this network's country.
const SENT_ON = /换单发往目的地|sends it on under a new number/;

/** Whether the parcel goes back to its sender, or is a return that the recipient of an earlier parcel sends. */
function goesBack(result: CarrierResult): boolean {
  const events = result.events ?? [];
  // A null sender is the account a return goes to (`CarrierResult.sender_name`).
  return result.sender_name === null || result.current_stage === 'returned' || result.return_state === 'under_way'
    || events.some((event) => event.stage === 'returned' || event.provider_leg === 'return')
    || events.find((event) => event.return_state)?.return_state === 'under_way';
}

/**
 * The answer with the country its carrier delivers in as its destination, where it names none: not on a return or a parcel
 * a transit warehouse sends on under another number, nor where the recipient's address or the newest place after a scan
 * at home is in another country. Scans abroad ahead of the first one at home are a parcel that came in.
 */
export function readHomeDestination(carrier: string, result: CarrierResult): CarrierResult {
  const home = DELIVERS_IN.get(carrier);
  if (!home || result.destination_country || result.destination_country_name || goesBack(result)) return result;
  const town = result.receiver_address?.split('\n').at(-1);
  if ((locatePlace(town, { countries: [home], carriers: [carrier] })?.country ?? home) !== home) return result;
  const events = result.events ?? [];
  if (events.some((event) => SENT_ON.test(event.description ?? ''))) return result;
  const countries = placesForEvents(events.map((event) => event.location), {
    carriers: [carrier], stages: events.map((event) => event.stage), points: events.map((event) => event.point),
  }).flatMap((place) => place ? [place.country] : []);
  return countries[0] !== home && countries.includes(home) ? result : { ...result, destination_country: home };
}
