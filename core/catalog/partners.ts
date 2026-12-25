import type { CarrierId } from '../../generated/catalog.js';
import { detectCarrierMatch, isValidS10TrackingNumber, parseTrackingInput } from '../detection/index.js';
import type { CarrierResult } from '../result/index.js';
import { countryCode } from '../time/zones.js';
import { CARRIER_DEFINITIONS } from './definitions.js';
import { carrierIdFromPartner, carrierIdsFromPartnerLinks, nationalPostCandidate } from './hints.js';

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

/** The integrators that deliver everywhere. The catalog gives a network without a home market no countries, as it does a platform. */
const WORLDWIDE: ReadonlySet<string> = new Set(['dhl-express', 'fedex', 'tnt', 'ups']);

/**
 * Whether a carrier works in the country, an ISO code: the catalog lists it there, it is the country's post, as La Poste
 * is Réunion's and USPS Puerto Rico's, or it delivers everywhere.
 */
export const serves = (carrier: string, country: string): boolean =>
  WORLDWIDE.has(carrier) || (CARRIER_DEFINITIONS[carrier as CarrierId]?.countries?.includes(country) ?? false)
  || nationalPostCandidate(country) === carrier;

/** Whether a postal number was issued elsewhere than where the parcel goes. An overseas territory's numbers end in the letters of the country whose post serves it. */
function issuedElsewhere(reference: string, country: string): boolean {
  if (!isValidS10TrackingNumber(reference)) return false;
  const home = CARRIER_DEFINITIONS[nationalPostCandidate(country) as CarrierId]?.countries;
  return reference.slice(-2) !== (home && !home.includes(country) ? home[0] : country);
}

/**
 * Series a forwarder numbers a partner's parcels in, by the country the partner delivers in. The partner tracks them, but
 * they are too much like the forwarder's own numbers for a detection rule: Yanwen's for Intelcom.
 */
const FORWARDERS_SERIES: ReadonlyArray<readonly [country: string, shape: RegExp, carrier: CarrierId]> = [
  ['CA', /^YW0[67]\d{7}$/, 'intelcom'],
];

/**
 * The carrier a partner's number names by itself for a parcel to `country`, among those that work there. A rule claims
 * the number for it at high confidence, or it is the only one there that number evidence backs, such as the date in an
 * iMile waybill or a check digit, or the only one there that offers a number with letters, such as Emile's `EM…CA`.
 * The integrators deliver everywhere, so a shape of theirs alone names none of them. A postal number names its issuer,
 * which delivers it only at home.
 */
export function carrierOfPartnerNumber(reference: string, country: string): string | undefined {
  if (issuedElsewhere(reference, country)) return undefined;
  const { carrier, confidence, candidates, preferred } = detectCarrierMatch(reference);
  if (confidence === 'high') return carrier !== 'unknown' && serves(carrier, country) ? carrier : undefined;
  const series = FORWARDERS_SERIES.find(([where, shape]) => where === country && shape.test(reference))?.[2];
  if (series) return series;
  const local = candidates.filter((candidate) => !WORLDWIDE.has(candidate) && serves(candidate, country));
  const backed = local.filter((candidate) => preferred.includes(candidate));
  if (backed.length) return backed.length === 1 ? backed[0] : undefined;
  return local.length === 1 && /[A-Z]/.test(reference) && !isValidS10TrackingNumber(reference) ? local[0] : undefined;
}

/** The last-mile carrier a reply names without its number: the one the catalog knows by the name, if it works in `country`. */
export function namedCarrier(origin: string, name: string, country: string): string | undefined {
  const carrier = carrierIdFromPartner(name);
  return carrier && carrier !== origin && serves(carrier, country) ? carrier : undefined;
}

/**
 * The last-mile carrier a forwarder's reply names beside the number it gives there. The catalog must know the name or
 * the site, and one of that carrier's rules must offer the number. Forwarders also name the post they export through,
 * such as China Post for a parcel to Japan: a carrier is named only when it works in the destination, and never for a
 * postal number issued in another country. A name the catalog cannot place there, "GOFO" with the site of its network
 * in the United States or "correos" with Chile's, leaves it to the number (`carrierOfPartnerNumber`).
 */
export function namedPartner(origin: string, name: string, website: string, reference: string, country: string): string | undefined {
  if (!country || issuedElsewhere(reference, country)) return undefined;
  const carrier = carrierIdFromPartner(name, website);
  if (carrier === origin) return undefined;
  if (carrier && serves(carrier, country)) return (detectCarrierMatch(reference).candidates as string[]).includes(carrier) ? carrier : undefined;
  const owner = name ? carrierOfPartnerNumber(reference, country) : undefined;
  return owner === origin ? undefined : owner;
}

/**
 * An answer that gives its delivery partner's number and names nobody, with the carrier the number names
 * (`carrierOfPartnerNumber`) where the parcel goes. A scan that links another carrier's site leaves it unnamed.
 */
export function withPartnerName(origin: string, result: CarrierResult): CarrierResult {
  const reference = result.delivery_tracking_number, country = countryCode(result.destination_country ?? result.destination_country_name);
  if (result.delivery_carrier || typeof reference !== 'string' || !country) return result;
  const carrier = carrierOfPartnerNumber(reference, country);
  if (!carrier || carrier === origin) return result;
  const linked = carrierIdsFromPartnerLinks([result.last_status_text, ...(result.events ?? []).map((event) => event.description)], origin);
  return linked.some((other) => other !== carrier) ? result : { ...result, delivery_carrier: carrier };
}
