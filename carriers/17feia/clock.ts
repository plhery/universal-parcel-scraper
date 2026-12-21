import { countryTimeZone } from '../../core/time/index.js';
import { mainZone } from '../../places/zones.js';

/** 17FEIA's backend keeps the order data and its warehouse's steps before the flight on Beijing time. */
export const SEVENTEENFEIA_HOME_ZONE = 'Asia/Shanghai';

/**
 * The words of the order data, of the steps at the warehouse in China before
 * the flight and of the truck's entry into the EU and arrival in Poland, which
 * the parser reads on Beijing time by their label or place.
 */
const HOME_WORDINGS: ReadonlySet<string> = new Set([
  'item information received.', 'warehouse receipt.', 'the package is on the way to the facility.',
  'the order has information pending customer confirmation.', 'order confirmed.',
  'order dispatched from warehouse.', 'export declaration in progress.', 'entered the eu.', 'arrived in poland',
]);

/**
 * The truck's arrival in a country before the EU or in the United Kingdom,
 * whose name the parser makes the row's place; a copy keeps only the words. The queue at the EU's border, after
 * Belarus and before the truck enters the EU, is on Belarus's side: the
 * adapter's row borrows Belarus's clock from the arrival before it.
 */
const ROAD_WORDINGS: Readonly<Record<string, string>> = {
  'arrived in kazakhstan': 'KZ', 'arrived in russia': 'RU', 'arrived in belarus': 'BY', 'entry into the united kingdom.': 'GB',
};
const EU_QUEUE = /^arrived at eu border, queuing for entry\b/;

/**
 * The zone of a copy of a 17FEIA row that kept its words but not its label or
 * country (Ship24's "Order Confirmed., OTHER"): Beijing for the order data,
 * the warehouse's steps and the truck's rows in the EU, the country's for the
 * truck's arrival in it before the EU, and for
 * a relayed scan the clock of the single-zone country its place ends with
 * ("Hamm (DE)"). Null otherwise: the flight's and customs' milestones keep
 * their wall clocks, as the parser leaves them.
 */
export function seventeenFeiaCopyZone(wording: string, location: string): string | null {
  const country = /\(([A-Z]{2})\)$/.exec(location.trim())?.[1];
  if (country) return countryTimeZone(country);
  const words = wording.trim().toLowerCase();
  const road = Object.hasOwn(ROAD_WORDINGS, words) ? ROAD_WORDINGS[words]! : EU_QUEUE.test(words) ? 'BY' : null;
  if (road) return mainZone(road);
  return HOME_WORDINGS.has(words) ? SEVENTEENFEIA_HOME_ZONE : null;
}
