import { locatePlace, placeTimeZone } from '../../places/index.js';

const GREATER_CHINA: ReadonlySet<string> = new Set(['CN', 'HK', 'MO', 'TW']);
/** A letter in a script other than Latin or Chinese, such as Cyrillic. */
const OWN_SCRIPT = /(?![\p{Script=Latin}\p{Script=Han}])\p{L}/u;

/**
 * The clock of a China Post row the destination post wrote, placed by its office in that post's own script, such as
 * Russian Post's "Москва 44": the town's, as China Post's adapter reads the destination post's rows. 17TRACK and
 * Track123 label them with China's offset, so a Moscow row at midnight showed on the evening before. A place in
 * Chinese is China Post's own wording, abroad or not, and a town in China, Hong Kong, Macao or Taiwan is China Post's.
 * A place in Latin letters alone keeps China's offset: USPS's rows China Post relays, such as "Salt Lake City, UT
 * 84104", come on Beijing's clock, and read on the town's they fell hours after the lookup that returned them.
 */
export function chinaPostOfficeAbroadZone(location: string): string | undefined {
  if (!location.trim() || /\p{Script=Han}/u.test(location) || !OWN_SCRIPT.test(location)) return undefined;
  const place = locatePlace(location);
  return place?.precision === 'city' && !GREATER_CHINA.has(place.country) ? placeTimeZone(place) ?? undefined : undefined;
}
