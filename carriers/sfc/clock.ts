import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { locatePlace } from '../../places/index.js';
import { hasSeveralClocks, mainZone } from '../../places/zones.js';
import { ESTIMATE, NOTICE, sfcMappedStage } from './status.js';

const HOME = new Set(['CN', 'HK', 'MO']);

// SFC's own rows up to the flight out of China, with the notices it writes there: on Beijing's clock.
const ORIGIN_LEG = new Set([
  'shipment information sent to sfc', 'sfc driver pick-up', 'arrived at sfc warehouse', 'arrive sfc warehouse in processing',
  'departured from sfc warehouse', 'in transit to the international airport to abroad', 'cargo have been handed over to line-haul',
  'arrive at international airport', 'flight departure from international airport to abroad',
  'shipment started the customs clearance process at origin', NOTICE,
]);

// SFC's own wording, without the partner's text it puts in brackets after it.
const own = (wording: string): string => normalizeStatusWording(wording.replace(/\s*[(（][\s\S]*$/, ''));

/**
 * The clock of a scan SFC files from the destination: the airport's and customs' rows there and the
 * delivering courier's. SFC gives them at the destination's wall clock, and a provider that reads the
 * whole feed on Beijing's put a Mexican courier's scans fourteen hours before that courier's own rows
 * of them, and the landing in Mexico seven hours after the take-off in China.
 *
 * The zone of the destination country when it keeps one clock; null keeps the wall clock, in a country
 * of several, as SFC names the courier's depots by codes no gazetteer places, or with no destination
 * known. Null too for a row with no place whose wording SFC's map does not list, which nothing puts on
 * either side. Undefined for SFC's own rows: a place in China ("China.Shenzhen", or a town alone), or a
 * wording of its legs there.
 */
export function sfcAbroadZone(location: string, wording: string, destination: string | null): string | null | undefined {
  const place = location.trim();
  const key = own(wording);
  // SFC names the country before the town, joined by a dot.
  const named = place ? countryCode(place.split('.')[0]!.trim()) : null;
  if (named ? HOME.has(named) : place && HOME.has(locatePlace(place, { countries: [], carriers: ['sfc'] })?.country ?? '')) return undefined;
  if (ORIGIN_LEG.has(key) || ESTIMATE.test(key) || /^last mile courier\s*=>/.test(key)) return undefined;
  if (!place && !sfcMappedStage(key)) return null;
  const bound = named ?? countryCode(destination);
  return !bound || HOME.has(bound) || hasSeveralClocks(bound) ? null : mainZone(bound);
}
