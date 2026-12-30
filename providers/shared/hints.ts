/**
 * Carrier names a universal provider reports for a shipment, mapped to catalog
 * ids when the mapping is unambiguous.
 *
 * The names are discovery hints: routing may use one to try a dedicated
 * adapter, but only that adapter confirming the shipment adopts the carrier.
 * Nothing here decides a carrier on its own.
 */
import type { CarrierId } from '../../generated/catalog.js';
import { carrierTimezone } from '../../core/catalog/index.js';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { followsPartnerNumbers, partnerNumberOwner, tracksPartnerNumbers } from '../../core/catalog/partners.js';
import { brandCarrierIds, brandNameCountry, brandTimeZones, carrierBrand, carrierIdFromName, carrierNameCountryZone, isAmbiguousBrandName, isCarrierFeedName } from '../../core/catalog/hints.js';
import { isBoxtalReference } from '../../core/detection/boxtal.js';
import { checksumFailures } from '../../core/detection/detect.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { fedexTrackedNumber } from '../../core/detection/fedex.js';
import { glsItalyLabelShipment } from '../../core/detection/gls.js';
import { isYundaDomesticWaybill } from '../../core/detection/yunda.js';
import { sharedClockZone } from '../../core/time/index.js';

export { isKnownCarrierName } from '../../core/catalog/hints.js';

/**
 * A bare brand ("DPD Group") names several catalog networks; the number can
 * still pick one. Keep the networks whose detection rules match it, then the
 * one a preferred rule backs, such as a DPD depot range. Anything else stays
 * unresolved rather than guessed. `leg` keeps only the networks that can be
 * the one named.
 */
export function brandCarrierForNumber(name: string, trackingNumber: string, leg?: (network: string) => boolean): string | undefined {
  const networks = brandCarrierIds(name).filter((id) => !leg || leg(id));
  if (!networks.length) return undefined;
  const detected = detectCarrierMatch(trackingNumber);
  const matching = networks.filter((id) => detected.candidates.includes(id as CarrierId));
  if (matching.length === 1) return matching[0];
  const preferred = matching.filter((id) => detected.preferred.includes(id as CarrierId));
  return preferred.length === 1 ? preferred[0] : undefined;
}

/**
 * A brand named with a country ("DPD (FR)") whose networks the name alone does not tell apart,
 * as DPD's, names the one network the number fits when that network serves the country:
 * DPD France for its own `250` labels. A number several networks fit stays unresolved, since
 * 17TRACK's "DPD (BE)" also covers parcels DPD places in the Netherlands.
 */
function countryBrandCarrierForNumber(name: string, trackingNumber: string, leg?: (network: string) => boolean): string | undefined {
  const named = brandNameCountry(name);
  const network = named && brandCarrierForNumber(named.brand, trackingNumber, leg);
  return network && CARRIER_DEFINITIONS[network as CarrierId].countries?.includes(named.country) ? network : undefined;
}

/** A courier name's clock: its catalog carrier's, the country it names, or its brand's shared one. */
export function courierZone(name: string, number: string, wall: string): string | null {
  const carrier = carrierIdFromName(name) ?? brandCarrierForNumber(name, number);
  const zone = carrier ? carrierTimezone(carrier) : 'UTC';
  if (zone !== 'UTC') return zone;
  return carrierNameCountryZone(name) ?? sharedClockZone(brandTimeZones(name), wall);
}

/**
 * Every clock a courier name can keep: its catalog carrier's, the country it
 * names, or each of its brand's networks' ("DPD"). Empty when the name says
 * nothing of its clock, so that it rules no zone out.
 */
export function courierClocks(name: string, number: string): string[] {
  const carrier = carrierIdFromName(name) ?? brandCarrierForNumber(name, number);
  const zone = carrier ? carrierTimezone(carrier) : 'UTC';
  if (zone !== 'UTC') return [zone];
  const country = carrierNameCountryZone(name);
  return country ? [country] : brandTimeZones(name);
}

/**
 * Detection rules whose check digit the carrier's own adapter verifies before
 * any request: it refuses a number that fits the rule but fails the check as
 * invalid input, whatever other carriers' rules make of the number. Other
 * rules are left out, because their carrier may still know such a number.
 */
export const ADAPTER_CHECKED_RULES: ReadonlySet<string> = new Set([
  'dhl-express-waybill', 'gls-fr-4', 'mondial-relay-1',
  // FedEx label barcodes, tracked by the number they carry.
  'fedex-3', 'fedex-label-barcode', 'fedex-4',
  // S10 postal items.
  'an-post-1', 'austrian-post-2', 'bpost-3', 'bring-posten-1', 'canada-post-2', 'china-post-1', 'correios-br-1',
  'correos-chile-2', 'ctt-1', 'hongkong-post-1', 'india-post-1', 'japan-post-1', 'la-poste-tunisienne-s10', 'nz-post-1',
  'poczta-polska-s10', 'postnord-2', 'thailand-post-1', 'ukrposhta-s10', 'usps-s10',
]);

/**
 * Rules whose failed check digit rules out a provider naming their carrier,
 * though its adapter still tracks the number. Every public 12-digit FedEx
 * number passes FedEx's, and providers name FedEx for DHL Paket numbers that
 * fail it.
 */
const NAME_CHECKED_RULES: ReadonlySet<string> = new Set(['fedex-1']);

/**
 * Carriers whose adapter refuses any number outside these shapes as invalid
 * input before any request. Providers name FedEx for 18-digit SSCCs that
 * shippers print, which FedEx's tracker does not know. 17TRACK's "uda
 * International" entry stands for Yunda, whose domestic feed refuses its
 * international identifiers. A provider names Boxtal, whose copy of the scans
 * it shows, beside the carrier that numbered the parcel, while Boxtal's own
 * tracker takes its booking references alone.
 */
const ADAPTER_NUMBERS: Readonly<Record<string, (trackingNumber: string) => boolean>> = {
  boxtal: isBoxtalReference,
  fedex: (trackingNumber) => fedexTrackedNumber(trackingNumber) !== null,
  yunda: isYundaDomesticWaybill,
};

/**
 * Carriers whose name providers also write for a sister company's shipments,
 * which only the number tells apart: Postal Ninja names FAN Courier for FAN
 * Courier International's, and Ship24 names Correos de España for Correos
 * Express's. The sister whose rule fits a number the named carrier's rules do
 * not, or whose adapter takes it among the shapes below, is the hint.
 */
const NAME_SISTERS: Readonly<Record<string, readonly string[]>> = {
  'correos-spain': ['correos-express'],
  'fan-courier': ['fan-courier-international'],
};

/**
 * Shapes a carrier's adapter takes that its detection rules leave to a provider's name, since
 * many carriers print them: DPD UK finds a parcel by the ten digits after its depot prefix,
 * GLS Spain by the customer's fourteen-digit barcode on its labels or the sender's reference, two
 * letters and eight digits for one shop, a shape GLS Italy's shipment numbers share, GLS Italy by the
 * shipment number its labels' barcode starts with, a shape Chinese forwarders' numbers share,
 * Correos Express by its 16 or 23 digits without a check digit or an issue month, and DHL Freight by
 * a consignment ID or the sender's reference, nine to eleven digits. A provider naming the carrier
 * for such a number names it, not a network of its brand or a sister company whose rule fits the
 * number (DHL eCommerce Poland's eleven digits, DPD Ireland's ten, GLS Netherlands' fourteen, GLS
 * Italy's two letters and eight digits), and the bare brand named beside it does not stand for a group.
 */
const NAMED_NUMBERS: Readonly<Record<string, (trackingNumber: string) => boolean>> = {
  'correos-express': (trackingNumber) => /^(?:\d{16}|\d{23})$/.test(trackingNumber),
  'dhl-freight': (trackingNumber) => /^\d{9,11}$/.test(trackingNumber),
  'dpd-uk': (trackingNumber) => /^\d{10}$/.test(trackingNumber),
  'gls-es': (trackingNumber) => /^(?:\d{14}|[A-Z]{2}\d{8})$/.test(trackingNumber),
  'gls-it': (trackingNumber) => glsItalyLabelShipment(trackingNumber) !== null,
};

// A carrier's name: letters with their marks (Thai, Lao and Indic scripts write vowels as marks), digits and
// the punctuation names carry (GO! Express, Kuehne+Nagel, WE|DO, time:matters, A/S, «…», （…）), but no address.
const CARRIER_NAME = /^(?!.*:\/\/)[\p{L}\p{M}\p{N} .,&'’‘()（）«»+!:/|@·・–—-]+$/u;

/**
 * Names are hints only. A direct adapter must confirm the shipment before
 * adoption. The looked-up number resolves a bare brand name, and rules out a
 * carrier whose adapter would refuse it for a failed check digit or its shape,
 * or whose numbers all pass a check it fails. A tracker
 * that also finds parcels by their delivery partner's number ("Global Eco",
 * Evri International's tracker) names the partner whose rule claims it.
 * Several names that all map to the catalog can be one journey's legs; see
 * `journeyOwner`. Beside Cainiao, a bare brand names its network that
 * delivers at home. A bare brand none of whose networks fits the number names
 * a group, such as "DPD Group" beside BRT, its network in Italy, and so does one
 * with no network of its own, such as "Cirro" beside GOFO: beside a carrier
 * whose rule fits the number, it leaves that carrier's hint. The postal union's feed ("UPU") is
 * no carrier and owns no number: it is reported, and the hint is read from the other names.
 */
export function universalCarrierHints(raw: unknown[], trackingNumber?: string): { reported_carriers: string[]; discovered_carrier?: string } {
  const names = [...new Set(raw.filter((value): value is string => typeof value === 'string'
    && value.length <= 80 && CARRIER_NAME.test(value)).map((value) => value.trim()))].filter(Boolean).slice(0, 10);
  const refused = new Set(trackingNumber ? [...checksumFailures(trackingNumber)
    .filter(({ rule }) => ADAPTER_CHECKED_RULES.has(rule) || NAME_CHECKED_RULES.has(rule)).map(({ carrier }) => carrier as string),
  ...Object.keys(ADAPTER_NUMBERS).filter((carrier) => !ADAPTER_NUMBERS[carrier]!(trackingNumber))] : []);
  const fitting = trackingNumber ? detectCarrierMatch(trackingNumber).candidates as readonly string[] : [];
  const detected = new Set<string>();
  const inFull = new Set<string>();
  // Cainiao follows a parcel from abroad under its delivery carrier's number,
  // so a brand named beside it delivers at home: Evri UK, not Evri
  // International, which hands parcels to partners abroad.
  const inbound = names.some((name) => followsPartnerNumbers(carrierIdFromName(name) ?? ''));
  const leg = inbound ? (network: string) => !tracksPartnerNumbers(network) : undefined;
  let unmapped = false;
  let group = false;
  for (const name of names) {
    if (isCarrierFeedName(name)) continue;
    const own = carrierIdFromName(name);
    const named = own ?? (trackingNumber ? brandCarrierForNumber(name, trackingNumber, leg)
      ?? countryBrandCarrierForNumber(name, trackingNumber, leg) : undefined);
    const partner = named && trackingNumber ? partnerNumberOwner(named, trackingNumber) : undefined;
    // A brand's network none of whose rules fits the number names the network of the
    // brand the number points to: a provider files DPD UK's depot numbers under DPD France.
    // So does a bare brand that is one network's own name: plain "Evri" is Evri UK, but
    // Evri International for the barcodes whose sixth place is a C.
    const fits = own !== undefined && trackingNumber !== undefined
      && (fitting.includes(own) || NAMED_NUMBERS[own]?.(trackingNumber) === true);
    const brand = own ? carrierBrand(own) : undefined;
    const sibling = !partner && brand && trackingNumber && (!fits || brandCarrierIds(name).length)
      ? brandCarrierForNumber(brand, trackingNumber, leg) : undefined;
    const sister = !partner && !sibling && own && trackingNumber && !fits
      ? NAME_SISTERS[own]?.find((id) => fitting.includes(id) || NAMED_NUMBERS[id]?.(trackingNumber) === true) : undefined;
    const carrier = partner ?? sibling ?? sister ?? named;
    const networks = carrier || !trackingNumber ? [] : brandCarrierIds(name);
    if (networks.length && !networks.some((id) => fitting.includes(id))) group = true;
    // A bare brand without networks of its own ("Cirro", "CTT") stands for a group too.
    else if (!carrier && isAmbiguousBrandName(name)) group = true;
    else if (!carrier) unmapped = true;
    else if (!refused.has(carrier)) {
      detected.add(carrier);
      if (own && (!sibling || sibling === own) && !sister) inFull.add(carrier);
    }
  }
  // A name outside the catalog may be the number's owner, so it leaves no hint.
  if (group && ![...detected].some((carrier) => fitting.includes(carrier)
    || (trackingNumber !== undefined && NAMED_NUMBERS[carrier]?.(trackingNumber) === true))) unmapped = true;
  const discovered = unmapped ? undefined : detected.size === 1 ? [...detected][0]
    : detected.size > 1 && trackingNumber ? journeyOwner([...detected], trackingNumber, inFull) : undefined;
  return { reported_carriers: names, ...(discovered ? { discovered_carrier: discovered } : {}) };
}

/**
 * A provider can name an origin and the carrier it hands the parcel to, such
 * as DHLink and SwiftX. The number is the one carrier's whose rules fit it,
 * or that a preferred rule backs among several, else the one named in full
 * beside networks a bare brand left to the number's shape. When none fits, Cainiao, which
 * follows a parcel under its delivery carrier's number, leaves the one carrier
 * named beside it. Otherwise a carrier whose numbers all have a layout of their own
 * (only high-confidence rules, SwiftX's SWX and eighteen digits) is named for
 * its own leg, and the one carrier left is the hint.
 */
function journeyOwner(carriers: readonly string[], trackingNumber: string, inFull: ReadonlySet<string>): string | undefined {
  const { carrier: issuer, confidence, candidates, preferred } = detectCarrierMatch(trackingNumber);
  const fitting = carriers.filter((carrier) => candidates.includes(carrier as CarrierId));
  if (fitting.length === 1) return fitting[0];
  if (fitting.length > 1) {
    const backed = fitting.filter((carrier) => preferred.includes(carrier as CarrierId));
    if (backed.length === 1) return backed[0];
    const named = (backed.length ? backed : fitting).filter((carrier) => inFull.has(carrier));
    return named.length === 1 && named.length < fitting.length ? named[0] : undefined;
  }
  // A number only universal providers track for its issuer leaves the carrier recognition asks
  // about it: DHLink, named beside the carrier it hands a Juxi Express parcel to.
  const asked = confidence === 'high' && issuer !== 'intl-post'
    ? recognitionCandidates(trackingNumber).filter(({ carrier }) => carriers.includes(carrier)) : [];
  if (asked.length === 1) return asked[0]!.carrier;
  const delivering = carriers.filter((carrier) => !followsPartnerNumbers(carrier));
  if (delivering.length === 1 && delivering.length < carriers.length) return delivering[0];
  const open = carriers.filter((carrier) => {
    const rules = CARRIER_DEFINITIONS[carrier as CarrierId]?.detectionRules ?? [];
    return rules.length === 0 || rules.some((rule) => rule.confidence !== 'high');
  });
  return open.length === 1 ? open[0] : undefined;
}
