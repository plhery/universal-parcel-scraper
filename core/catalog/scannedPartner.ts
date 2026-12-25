import type { CarrierId } from '../../generated/catalog.js';
import { detectCarrierMatch } from '../detection/index.js';
import type { CarrierResult } from '../result/index.js';
import { countryCode } from '../time/zones.js';
import { CARRIER_DEFINITIONS } from './definitions.js';
import { brandCarrierIds } from './hints.js';
import { serves } from './partners.js';

/**
 * What couriers write of themselves in their own scans: the sentence names the courier that wrote it, whoever copies it.
 * A sentence that only mentions a courier ("not US Postal Service") is not one. A brand with a network in each country
 * stands for the one where the parcel goes. UPS is left out: its Mail Innovations line writes the same sentences for
 * parcels that USPS delivers.
 */
const COURIER_WORDS: ReadonlyArray<readonly [writes: RegExp, courier: { carrier: CarrierId } | { brand: string }]> = [
  [/\bUSPS (?:(?:Regional|Origin|Destination|Processing|Distribution) ){0,2}Facility\b|\bUSPS (?:Awaiting Item|picked up item|in possession of item|waiting for items)\b|\bwhen USPS receives the package\b|^U\.S\. Postal Service,/i, { carrier: 'usps' }],
  [/\bShipment information sent to FedEx\b|\b(?:Arrived at|Departed|Left|At local|On) FedEx (?:hub|location|origin facility|facility|vehicle)\b|货件信息已发送给 ?FedEx/i, { carrier: 'fedex' }],
  [/\bPendiente de recepción en CTT Express\b/i, { carrier: 'ctt-express' }],
  // DHL Paket's, whose parcels to other countries go to a partner of its own there.
  [/\bprovided by the sender to DHL electronically\b|\bshipment (?:is )?in transit to DHL\b/i, { carrier: 'dhl' }],
  [/【iMile [^】]{1,60}】|\bfrom iMile [^,.]{1,40} DC Center\b/i, { carrier: 'imile' }],
  [/\balong Poste Italiane[’'´]?s logistic network\b/i, { carrier: 'poste-italiane' }],
  [/\b(?:votre|your) Colissimo\b/i, { carrier: 'la-poste' }],
  [/\bto Colis Privé|\bpris en charge par Colis Privé/i, { carrier: 'colis-prive' }],
  [/\bGOFO (?:Regional (?:Destination )?(?:Hub|Facility)|Delivery Station)\b|\bplease contact GOFO\b|\bContact GOFO at\b/i, { brand: 'GOFO' }],
  [/\b(?:received|approved) by Australia Post\b/i, { carrier: 'australia-post' }],
  [/\bpicked up by Canada Post\b|\bnow with Canada Post\b/i, { carrier: 'canada-post' }],
  [/\bpicked up in DPD terminal\b|\bParcel handed to DPD\b|\bScanned By DPD\b/i, { brand: 'DPD' }],
  [/\bhanded over to GLS\b|\bin(?:to)? the GLS (?:IT )?system\b/i, { brand: 'GLS' }],
  [/\belektronisch an J&T Express übermittelt\b/i, { carrier: 'j-and-t-de' }],
  [/\bSendung wurde Hermes elektronisch angekündigt\b|\bSendung wird an Hermes weitergeleitet\b/i, { carrier: 'hermes-de' }],
  [/\bParcel accepted by Evri gateway\b/i, { carrier: 'evri-uk' }],
  [/\byour chosen InPost Locker\b|\bon its way to InPost\b/i, { carrier: 'inpost' }],
];

/**
 * Whether the carrier sends parcels off from China and copies what the couriers at the other end write. WhatsShip
 * follows such parcels for the forwarders, and the catalog lists no country for it.
 */
const copiesCouriers = (carrier: string): boolean =>
  CARRIER_DEFINITIONS[carrier as CarrierId]?.countries?.[0] === 'CN' || carrier === 'whatsship';

/** The one courier working in `country` that the sentence is from. */
function writtenBy(description: string, country: string): string | undefined {
  const courier = COURIER_WORDS.find(([writes]) => writes.test(description))?.[1];
  if (!courier) return undefined;
  const networks = 'carrier' in courier ? [courier.carrier] : brandCarrierIds(courier.brand);
  const local = networks.filter((id) => serves(id, country));
  return local.length === 1 ? local[0] : undefined;
}

/**
 * An answer of a Chinese forwarder that names nobody for the last leg, with the courier whose own words its newest such
 * scan copies (`COURIER_WORDS`), if that courier works where the parcel goes. `delivery_carrier_source` says so: the
 * courier's number for the parcel is unknown, and it does not find the parcel by the forwarder's. A number the answer
 * gives for its partner must be one of the courier's shapes.
 */
export function withScannedPartner(origin: string, result: CarrierResult): CarrierResult {
  const country = countryCode(result.destination_country ?? result.destination_country_name);
  if (result.delivery_carrier || !country || country === 'CN' || !copiesCouriers(origin)) return result;
  const courier = (result.events ?? []).map((event) => writtenBy(event.description ?? '', country)).find((carrier) => carrier);
  const number = result.delivery_tracking_number;
  if (!courier || courier === origin
    || (number && !(detectCarrierMatch(number).candidates as string[]).includes(courier))) return result;
  return { ...result, delivery_carrier: courier, delivery_carrier_source: 'scans' };
}
