import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { locatePlace } from '../../places/index.js';
import { mainZone } from '../../places/zones.js';
import { dateWallClocks } from './gofo-rows.js';
import type { HualeiRow, HualeiZoneClock } from './hualei.js';

// GOFO France's data row, in GOFO's English, without a place, and its scans at the towns that make them.
const GOFO_FRANCE_CLOCK: HualeiZoneClock = { zone: 'Europe/Paris', basis: 'carrier' };
const GOFO_FRANCE_DATA = /^your package is being prepared by the sender and will be handed over to us soon\.?$/i;
const GOFO_FRANCE_SCAN = /^(?:arrived at sorting center|the package left sorting center|arrived at gofo regional destination facility|the driver is out for delivery|delivered by\b.*)$/i;

/**
 * GOFO France's clock for a row a tracker copies from it, null for another row: GOFO France's own reply gives the
 * same scan at the same digits to the second on Paris time. Its data row names no place, its scans a town in France.
 */
export function hualeiGofoFranceClock({ content, location }: HualeiRow): HualeiZoneClock | null {
  const words = content.trim();
  if (!location.trim()) return GOFO_FRANCE_DATA.test(words) ? GOFO_FRANCE_CLOCK : null;
  if (!GOFO_FRANCE_SCAN.test(words)) return null;
  const place = locatePlace(location, { countries: ['FR'] });
  return place?.country === 'FR' && place.precision === 'city' ? GOFO_FRANCE_CLOCK : null;
}

// DPD's row of the hand-over on the lines into Europe it ends, and DPD's clock where the record names no destination.
const HANDED_TO_DPD = /^parcel handed to DPD\.?$/i;
const DPD_ZONE = 'Europe/Berlin';
const CHINESE = /\p{Script=Han}/u;

/**
 * Whether a row is one a tracker copies from DPD: DPD's hand-over row, or a later one in English without a place, as
 * DPD's depot, round and delivery come after it.
 */
export function isHualeiDpdScan({ content, location, clock }: HualeiRow, rows: readonly HualeiRow[]): boolean {
  if (location.trim() || CHINESE.test(content)) return false;
  return HANDED_TO_DPD.test(content.trim())
    || rows.some((row) => HANDED_TO_DPD.test(row.content.trim()) && !row.location.trim() && row.clock < clock);
}

/**
 * The result with the rows a tracker copies from DPD dated on the destination's clock: DPD's own reply gives the
 * same scans at the same digits to the second there. The tenant's clock option keeps those rows as wall clocks.
 */
export function dateHualeiDpdRows(result: CarrierResult): CarrierResult {
  const handed = result.events?.filter((event) => !event.time && !event.location && HANDED_TO_DPD.test(event.description?.trim() ?? ''))
    .map((event) => event.local_time ?? '').sort()[0];
  if (!handed) return result;
  const country = /^[A-Z]{2}$/.test(result.destination_country ?? '') ? mainZone(result.destination_country!) : null;
  const clock = country ? { zone: country, basis: 'destination' as const } : { zone: DPD_ZONE, basis: 'carrier' as const };
  return dateWallClocks(result, (event: CarrierEvent) => (event.location || event.local_time! < handed ? null : clock));
}
