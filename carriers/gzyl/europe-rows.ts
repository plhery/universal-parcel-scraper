import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { locatePlace } from '../../places/index.js';
import { mainZone } from '../../places/zones.js';
import { dateWallClocks } from './gofo-rows.js';
import type { HualeiRow, HualeiZoneClock } from './hualei.js';

// GOFO France's data row, in GOFO's English, without a place, and its scans at the towns that make them.
const GOFO_FRANCE_CLOCK: HualeiZoneClock = { zone: 'Europe/Paris', basis: 'carrier' };
const GOFO_FRANCE_DATA = /^your package is being prepared by the sender and will be handed over to us soon\.?$/i;
const GOFO_FRANCE_SCAN = /^(?:arrived at sorting center|the package left sorting center|arrived at gofo regional destination facility|the driver is out for delivery|delivery failed, type: .*|your package has been back to the sorting center, type: .*|delivered by\b.*)$/i;

/** Whether a record's row, by its words alone, is one copied from GOFO France: its data row, or a scan beside that row. */
export const isGofoFranceRow = (words: string, record: readonly string[]): boolean => GOFO_FRANCE_DATA.test(words.trim())
  || (GOFO_FRANCE_SCAN.test(words.trim()) && record.some((other) => GOFO_FRANCE_DATA.test(other.trim())));

/**
 * GOFO France's clock for a row a tracker copies from it, null for another row: GOFO France's own reply gives the
 * same scan at the same digits to the second on Paris time. Its data row names no place, its scans a town in France.
 * A tracker that copies the scans without their towns passes its `rows`: they are GOFO France's beside its data row.
 */
export function hualeiGofoFranceClock({ content, location }: HualeiRow, rows: readonly HualeiRow[] = []): HualeiZoneClock | null {
  const words = content.trim();
  if (!location.trim()) return isGofoFranceRow(words, rows.map((row) => row.content)) ? GOFO_FRANCE_CLOCK : null;
  if (!GOFO_FRANCE_SCAN.test(words)) return null;
  const place = locatePlace(location, { countries: ['FR'] });
  return place?.country === 'FR' && place.precision === 'city' ? GOFO_FRANCE_CLOCK : null;
}

// The air agent's rows abroad, which lines of several tenants copy in the same English under the destination's code: its
// notice of the landing's day, the landing, its clearance agent's receipt, the release and the hand-over.
const AIR_AGENT_ROW = new RegExp(`^(?:flight eta [a-z]{3,9}[.?？]? ?\\d{1,2}|${[
  'arrival to the destination airport', '[a-z]{3}, customs clearance agent received the shipment in desti?nation country',
  'released from customs: customs cleared', 'in transit[，,] ?cargo is loaded and shipped to the carrier',
].join('|')})\\.?$`, 'i');

/**
 * Whether a row is one of the air agent's abroad, which are on the platform's clock: tenants hold the same row at the same
 * digits to the second, and the platform wrote some a few hours after those digits on Beijing's clock, before the
 * destination's would reach them.
 */
export const isHualeiAirAgentRow = ({ content, location }: HualeiRow): boolean =>
  /^(?!CN$)[A-Z]{2,3}$/.test(location.trim()) && AIR_AGENT_ROW.test(content.trim());

// Royal Mail's scans on the lines into the United Kingdom, under the country's code or an office after it ("GB SAMPLE DO").
const BRITISH_CLOCK: HualeiZoneClock = { zone: 'Europe/London', basis: 'carrier' };
const BRITISH_PLACE = /^GB(?: \p{L}.*)?$/u;
const BRITISH_SCAN = new RegExp(`^(?:${[
  'pre-advice', 'shipment received(?: in depot)?', 'shipment processed in depot', 'item received', 'received by local delivery company',
  'due to be delivered today', 'out for delivery', 'delivered(?: to safe ?place)?', 'parcel has been delivered successfully',
].join('|')})\\.?$`, 'i');

/**
 * Royal Mail's clock for a row a tracker copies from it, null for another row, the line's own under the same code
 * included. On Beijing's clock its rounds would leave before six in the evening and deliver before dawn. A line that
 * writes these scans on Beijing's clock places them at the office alone ("Sample DO").
 */
export const hualeiBritishClock = ({ content, location }: HualeiRow): HualeiZoneClock | null =>
  (BRITISH_PLACE.test(location.trim()) && BRITISH_SCAN.test(content.trim()) ? BRITISH_CLOCK : null);

// La Poste's sentences in English, under "fr" or a town before it.
const COLISSIMO_CLOCK: HualeiZoneClock = { zone: 'Europe/Paris', basis: 'carrier' };
const COLISSIMO_PLACE = /(?:^|,\s*)fr$/i;
const COLISSIMO_SCAN = /^your (?:parcel|colissimo)\b/i;

/**
 * La Poste's clock for a row a tracker copies from it in English, null for another row: its label comes an hour, on
 * French time, after the same label the tracker writes on UTC's clock.
 */
export const hualeiColissimoClock = ({ content, location }: HualeiRow): HualeiZoneClock | null =>
  (COLISSIMO_PLACE.test(location.trim()) && COLISSIMO_SCAN.test(content.trim()) ? COLISSIMO_CLOCK : null);

// The hand-over on a line whose tracker then copies the deliverer's rows without a place.
const FINAL_PROVIDER = /^delivery to final service provider\.?$/i;
const DELIVERER_SCAN = /^(?:shipment received in depot|out for delivery|delivered(?: to sender)?|undeliverable - return to sender|shipment misrouted)\.?$/i;

/** Whether a row without a place is the deliverer's scan after that hand-over, on the destination's wall clock. */
export const isHualeiDelivererScan = ({ content, location }: HualeiRow, rows: readonly HualeiRow[]): boolean => !location.trim()
  && DELIVERER_SCAN.test(content.trim()) && rows.some((row) => FINAL_PROVIDER.test(row.content.trim()));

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

// The last mile's rows that lines into the United Kingdom and Spain copy in capitals, under the country's code alone:
// "SHIPMENT RECEIVED IN DEPOT", "OUT FOR DELIVERY", "DELIVERED TO SAFE PLACE". The same feed's steps at the airport and
// through customs are the forwarder's, on the platform's clock.
const LAST_MILE_ZONES: Readonly<Record<string, string>> = { ES: 'Europe/Madrid', GB: 'Europe/London' };
const LAST_MILE_ROW = /^[A-Z][A-Z ,.'()-]{4,}$/;
const LAST_MILE_PLACE = /^(ES|GB)(?: \p{L}.*)?$/u;
const FORWARDER_STEP = /\b(?:airport|flight|customs|clearance)\b/i;

const capitalsZone = ({ content, location }: HualeiRow): string | undefined => {
  const country = location.trim();
  return Object.hasOwn(LAST_MILE_ZONES, country) && LAST_MILE_ROW.test(content.trim()) && !FORWARDER_STEP.test(content) ? LAST_MILE_ZONES[country] : undefined;
};

/**
 * The last mile's clock for a row copied from it in capitals under a country's code, and for the rows it adds after that
 * one in other words ("Parcel has been delivered successfully") or at an office; null for another row. In Spain CTT
 * Express's own sentence for the same scan comes on Beijing time seven hours later; in the United Kingdom Beijing time
 * would put the round on the evening before and the delivery at three in the morning.
 */
export function hualeiLastMileClock(row: HualeiRow, rows: readonly HualeiRow[]): HualeiZoneClock | null {
  const country = LAST_MILE_PLACE.exec(row.location.trim())?.[1];
  if (!country) return null;
  const zone = LAST_MILE_ZONES[country]!;
  const after = () => !CHINESE.test(row.content) && !FORWARDER_STEP.test(row.content) && rows.some((other) => other.clock < row.clock
    && (hualeiBritishClock(other)?.zone === zone || capitalsZone(other) === zone));
  return capitalsZone(row) || after() ? { zone, basis: 'destination' } : null;
}
