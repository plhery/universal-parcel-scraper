import type { CarrierId } from '../../generated/catalog.js';
import { detectCarrierMatch, parseTrackingInput } from '../detection/index.js';
import { CARRIER_DEFINITIONS } from './definitions.js';

export { followsPartnerNumbers } from './origins.js';

/**
 * Carriers whose tracker also finds a parcel by the number its delivery
 * partner gave it. Evri International answers Paack's, Hermes Germany's or
 * DHL's number with its own history of the parcel, Sengi Express Poste
 * Italiane's code for a parcel it carries to Italy, and 4PX DHL's number for a
 * parcel its German warehouse packs. That number is still the partner's, unlike
 * a number an origin follows the parcel under, such as the SDA waybill Sengi
 * Express also answers.
 */
const PARTNER_NUMBER_TRACKERS: ReadonlySet<string> = new Set(['evri', 'four-px', 'sengi-express']);

/** Whether the carrier's tracker also finds parcels by their delivery partner's number. */
export function tracksPartnerNumbers(carrier: string): boolean {
  return PARTNER_NUMBER_TRACKERS.has(carrier);
}

/**
 * The partner that owns a number reported under one of those trackers: the
 * carrier another catalog rule claims the number for at high confidence.
 */
export function partnerNumberOwner(carrier: string, number: string): string | undefined {
  if (!PARTNER_NUMBER_TRACKERS.has(carrier)) return undefined;
  const detected = detectCarrierMatch(number);
  return detected.confidence === 'high' && detected.carrier !== carrier ? detected.carrier : undefined;
}

/**
 * Carriers that track their merchants' own codes. Their rules suggest them for
 * some of those codes and describe no other, so a number outside the rules can
 * still be theirs.
 */
const MERCHANT_CODE_TRACKERS: ReadonlySet<string> = new Set(['hepsijet']);

/**
 * Whether a number that a reply gives for a delivery partner has the partner's
 * shape: one of the partner's detection rules offers it or, for a partner
 * without rules or one that tracks its merchants' own codes, the partner's own
 * tracking link in the reply opens that number.
 */
export function hasPartnerShape(partner: string, reference: string, link: string): boolean {
  if ((detectCarrierMatch(reference).candidates as string[]).includes(partner)) return true;
  if (!MERCHANT_CODE_TRACKERS.has(partner) && CARRIER_DEFINITIONS[partner as CarrierId]?.detectionRules.length !== 0) return false;
  const linked = parseTrackingInput(link);
  return linked.source === 'link' && linked.carrier === partner && linked.trackingNumber === reference;
}
