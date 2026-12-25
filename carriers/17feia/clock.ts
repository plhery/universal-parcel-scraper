import { countryTimeZone } from '../../core/time/index.js';
import { mainZone } from '../../places/zones.js';

/** 17FEIA's backend keeps the order data and its warehouse's steps before the flight on Beijing time. */
export const SEVENTEENFEIA_HOME_ZONE = 'Asia/Shanghai';

/**
 * The words of the order data, of the steps at the warehouse in China before
 * the flight, of the truck's entry into the EU and arrivals there, and of the
 * sea line's container to collect, which the parser reads on Beijing time by
 * their label, place or seconds.
 */
const HOME_WORDINGS: ReadonlySet<string> = new Set([
  'item information received.', 'warehouse receipt.', 'the package is on the way to the facility.',
  'the order has information pending customer confirmation.', 'order confirmed.',
  'order dispatched from warehouse.', 'export declaration in progress.', 'entered the eu.', 'arrived in poland',
  'arrived in latvia.', 'arrived in lithuania.', 'customs cleared – container pickup scheduled.',
]);

/**
 * The truck's arrival in a country before the EU or in the United Kingdom,
 * whose name the parser makes the row's place; a copy keeps only the words.
 */
const ROAD_WORDINGS: Readonly<Record<string, string>> = {
  'arrived in kazakhstan': 'KZ', 'arrived in russia': 'RU', 'arrived in belarus': 'BY', 'entry into the united kingdom.': 'GB',
};
/** The truck's queue at the EU's border, whose wording ends with an estimated entry: on Beijing time, like that entry. */
const EU_QUEUE = /^arrived at eu border, queuing for entry\b/;

/**
 * The zone of a copy of a 17FEIA row that kept its words but not its label or
 * country (Ship24's "Order Confirmed., OTHER"): Beijing for the order data,
 * the warehouse's steps, the sea line's container and the truck's rows from the EU's border on, the country's for the
 * truck's arrival in it before the EU, and for
 * a relayed scan the clock of the single-zone country its place ends with
 * ("Hamm (DE)"). Null otherwise: the flight's and customs' milestones keep
 * their wall clocks, as the parser leaves them.
 */
export function seventeenFeiaCopyZone(wording: string, location: string): string | null {
  const country = /\(([A-Z]{2})\)$/.exec(location.trim())?.[1];
  if (country) return countryTimeZone(country);
  const words = wording.trim().toLowerCase();
  const road = Object.hasOwn(ROAD_WORDINGS, words) ? ROAD_WORDINGS[words]! : null;
  if (road) return mainZone(road);
  return HOME_WORDINGS.has(words) || EU_QUEUE.test(words) ? SEVENTEENFEIA_HOME_ZONE : null;
}
