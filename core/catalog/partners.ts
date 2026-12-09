import { detectCarrierMatch } from '../detection/index.js';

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
