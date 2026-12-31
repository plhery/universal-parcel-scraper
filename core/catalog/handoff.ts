import type { CarrierResult } from '../result/index.js';
import { NoHistoryError } from '../errors/index.js';
import type { CarrierId } from '../../generated/catalog.js';
import { activeRequirements, CARRIER_DEFINITIONS, carrierAdapter, isAutomaticCarrier } from './definitions.js';
import { isColisPriveCredential } from './postcode.js';
import { carrierIdFromName, carrierIdsFromPartnerLinks, nationalPostCandidate } from './hints.js';
import { followsPartnerNumbers, serves } from './partners.js';
import { dhlExpressPieceId } from '../detection/dhlExpress.js';
import { detectCarrierMatch, isValidDhlExpressWaybill, isValidS10TrackingNumber, supportsSwissPostHandoff, type CarrierDetection } from '../detection/index.js';
import { isAcsVoucherNumber } from '../detection/acsCourier.js';
import { isAnotherPostItemAtChronopost } from '../detection/chronopost.js';
import { isCorreosChileLookup } from '../detection/correosChile.js';
import { isPosteItalianeLookup, posteItalianeLabelCode } from '../detection/posteItaliane.js';
import { isSpsLookup } from '../detection/sps.js';
import { isFlickpostReference } from '../detection/flickpost.js';
import { isFezDeliveryReference } from '../detection/fezDelivery.js';
import { isJunfengInternationalReference } from '../detection/junfengInternational.js';
import { isShipglobalUsReference } from '../detection/shipglobalUs.js';
import { isRoyaleInternationalReference } from '../detection/royaleInternational.js';
import { isTopdeliveryReference } from '../detection/topdelivery.js';
import { isKargoturkReference } from '../detection/kargoturk.js';
import { isProfitFieldsReference } from '../detection/profitFields.js';
import { isFtdNzReference } from '../detection/ftdNz.js';
import { isBestFreightCnReference } from '../detection/bestFreightCn.js';
import { isLhtexReference } from '../detection/lhtex.js';
import { isLmParcelReference } from '../detection/lmParcel.js';
import { isZnlogicReference } from '../detection/znlogic.js';
import { isPolonezReference } from '../detection/polonez.js';
import { isPostOneReference } from '../detection/postOne.js';
import { isSkladusaReference } from '../detection/skladusa.js';
import { isXcargoReference } from '../detection/xcargo.js';
import { isSeinoSuperExpressReference } from '../detection/seinoSuperExpress.js';
import { isVXpressReference } from '../detection/vXpress.js';
import { isAirspeedReference } from '../detection/airspeed.js';
import { isFreightwaysGlobalReference } from '../detection/freightwaysGlobal.js';
import { isFxdcPostReference } from '../detection/fxdcPost.js';
import { isFrontierCaReference } from '../detection/frontierCa.js';
import { isExpedicoReference } from '../detection/expedico.js';
import { isFanCourierReference } from '../detection/fanCourier.js';
import { isCostcoLogisticsReference } from '../detection/costcoLogistics.js';
import { isAeropostReference } from '../detection/aeropost.js';
import { isOmLogisticsReference } from '../detection/omLogistics.js';
import { isSicepatReference } from '../detection/sicepat.js';
import { isAneLogisticsReference } from '../detection/aneLogistics.js';
import { isTciFreightReference } from '../detection/tciFreight.js';
import { isZesExpressReference } from '../detection/zesExpress.js';
import { isJAndTBrReference } from '../detection/jAndTBr.js';
import { isOnlogExpressReference } from '../detection/onlogExpress.js';
import { isWhatsShipReference } from '../detection/whatsShip.js';
import { isZheldorReference } from '../detection/zheldor.js';
import { countryCode } from '../time/zones.js';

export interface DeliveryHandoff {
  carrier: string;
  number: string;
  basis: 'partner' | 'destination' | 'reference';
}

// Adapters that refuse every other reference, most before a request: asking them
// about a partner's number only fails, however often the hand-off is retried.
const REFERENCES_LOOKED_UP: Readonly<Record<string, (number: string) => boolean>> = {
  sicepat: isSicepatReference,
  aeropost: isAeropostReference,
  'ane-logistics': isAneLogisticsReference,
  'tci-freight': isTciFreightReference,
  'om-logistics': isOmLogisticsReference,
  'zes-express': isZesExpressReference,
  'j-and-t-br': isJAndTBrReference,
  'onlog-express': isOnlogExpressReference,
  whatsship: isWhatsShipReference,
  zheldor: isZheldorReference,
  'costco-logistics': isCostcoLogisticsReference,
  'seino-super-express': isSeinoSuperExpressReference,
  skladusa: isSkladusaReference,
  xcargo: isXcargoReference,
  'post-one': isPostOneReference,
  polonez: isPolonezReference, 'v-xpress': isVXpressReference, airspeed: isAirspeedReference, 'freightways-global': isFreightwaysGlobalReference, 'fxdc-post': isFxdcPostReference, 'frontier-ca': isFrontierCaReference,
  topdelivery: isTopdeliveryReference, kargoturk: isKargoturkReference, expedico: isExpedicoReference, 'fan-courier': isFanCourierReference,
  'ftd-nz': isFtdNzReference, 'best-freight-cn': isBestFreightCnReference, lhtex: isLhtexReference, 'profit-fields': isProfitFieldsReference, 'lm-parcel': isLmParcelReference, znlogic: isZnlogicReference,
  'fez-delivery': isFezDeliveryReference,
  'junfeng-international': isJunfengInternationalReference,
  'shipglobal-us': isShipglobalUsReference,
  'royale-international': isRoyaleInternationalReference,

  flickpost: isFlickpostReference,
  'poste-italiane': isPosteItalianeLookup,
  'slovak-parcel-service': isSpsLookup,
  // DHL Express tracks its waybills and the piece identifiers on its labels.
  'dhl-express': (number) => isValidDhlExpressWaybill(number) || dhlExpressPieceId(number) !== null,
  // Blue Dart's waybills have eleven digits; ICC Worldwide can link it to other references.
  'blue-dart': (number) => /^\d{11}$/.test(number),
  // Speedy and DPD Romania name ACS for the leg it delivers, by whatever reference they hold.
  'acs-courier': isAcsVoucherNumber,
  // Skroutz's own numbers; ACS names it for the parcels it hands over, by ACS's voucher.
  'skroutz-last-mile': (number) => /^[A-Z0-9]{13}$/.test(number),
  // La Poste refuses every number of the U series, whatever post issued it (carriers/la-poste/adapter.ts).
  'la-poste': (number) => !/^U[A-Z]\d{9}[A-Z]{2}$/.test(number),
  'correos-chile': isCorreosChileLookup,
  'qatar-post': isValidS10TrackingNumber,
  // Colis Privé opens a parcel only with its own number and the recipient's postcode, which no partner names.
  'colis-prive': isColisPriveCredential,
};

// DHL Paket's international parcels, its `C` postal numbers, go to the partner
// DHL names for their destination, not always that country's post: DHL Express
// in Poland and Switzerland, PostNord in Finland, Itella in Lithuania and
// Latvia, Meest in Ukraine, SPS in Slovakia, which is asked only about its own
// references (`REFERENCES_LOOKED_UP`). In the Netherlands, Spain and Portugal it is
// DHL's own network there, which holds them from the announcement on: DHL Paket's
// tracker gets no scan of some, and still says announced once they are delivered.
// The post delivers some in Spain and Portugal; DHL's arrival scan then links it,
// and a linked partner comes first. Null where the partner does not look up DHL's
// number, or where DHL's arrival scans link another partner than its country page
// names: DHL Express in Italy rather than SDA, Speedy in Bulgaria rather than
// Bulgarian Posts, which does not know these numbers. DHL's arrival scan then links
// the one that delivers. A partner's own record of the parcel proposes no post:
// Meest delivers in Ukraine itself.
const DHL_PARCEL_PARTNERS: Readonly<Record<string, CarrierId | null>> = {
  BG: null, CH: null, ES: 'dhl-ecommerce-es', FI: 'postnord', IT: null, LT: null, LV: null, NL: 'dhl-ecommerce-nl', PL: null,
  PT: 'dhl-ecommerce-es', SK: 'slovak-parcel-service', UA: 'meest',
};

// The letters UPU's S10 standard gives mail between countries: parcels, EMS, letter post and e-commerce
// parcels. The others are each post's own, for mail within its country or one agreed with another post
// (https://upu.int/UPU/media/upu/files/postalSolutions/programmesAndServices/standards/S10-12.pdf).
const INTERNATIONAL_S10 = /^[CEHLMQRUV]/;

// Waybills that take the S10 layout without being postal items: Morning Global's carry
// Madagascar's code, and one in ten passes the check digit. M-ONE's carry Serbia's
// code, and M-ONE delivers them itself. TTK Europe's carry the United Kingdom's code, and
// China Post delivers them under a domestic number of its own, which the record names. LP Express, Lietuvos
// paštas's parcel service, gives its own parcels CC, CH and HC numbers, which no post abroad knows.
const OWN_S10_LAYOUTS: Readonly<Record<string, RegExp>> = {
  'morning-global': /^(?:B[RS]|PR)\d{9}MG$/, 'm-one': /^[A-Z]{2}\d{9}RS$/, 'ttk-europe': /^TE\d{9}GB$/,
  'lietuvos-pastas': /^(?:CC|CH|HC)\d{9}LT$/,
};

/**
 * Posts whose own record shows an item leave the country, by the codes of its scans. Their numbers for mail between
 * countries also stand on items that stay at home or come from abroad, and a buyer elsewhere can be the one looking such
 * an item up: until that scan, the country of the lookup does not say where the item goes.
 */
const LEAVES_COUNTRY: Readonly<Record<string, {
  /** The shape of the post's own codes: an answer without one, such as a tracking service's, shows nothing either way. */
  own: RegExp;
  abroad: RegExp;
  /** A courier abroad delivers the item, and the post relays its scans: that country's post does not know the number. */
  courier?: RegExp;
}>> = {
  'an-post': { own: /^\d{1,4}$/, abroad: /^(?:5|40|66)$/, courier: /^(?:49|67|68|70)$/ },
  'lietuvos-pastas': { own: /^[A-Z]+(?:_[A-Z]+)*$/, abroad: /^DELIVERY_EXPORTED$/ },
  // Its cross-border scans carry the UPU's codes. An item without scans has only its state as a code, in small letters.
  'slovenska-posta': { own: /^(?:[A-Z0-9_-]+|[a-z_]+)$/, abroad: /^(?:IPS_E[A-Z]{2}(?:_[A-Z0-9]+)?|transit_there)$/ },
};

/** Whether the post's own record leaves it open that the item goes to the country it is looked up from. */
function mayGoWhereLookedUp(carrier: string, result: CarrierResult): boolean {
  const post = Object.hasOwn(LEAVES_COUNTRY, carrier) ? LEAVES_COUNTRY[carrier]! : undefined;
  if (!post) return true;
  const codes = [result.provider_code, ...(result.events ?? []).map((event) => event.provider_code)]
    .filter((code): code is string => typeof code === 'string' && post.own.test(code));
  return codes.length === 0 || (codes.some((code) => post.abroad.test(code)) && !codes.some((code) => post.courier?.test(code)));
}

// The DHL networks whose JJD plates DHL Paket's tracker holds no record of (carriers/dhl/README.md).
// DHL Express pieces are left out: DHL Paket shows the last-mile scans it adds to them.
const PLATES_UNKNOWN_TO_DHL_PAKET: ReadonlySet<string> = new Set(['dhl-ecommerce-es', 'dhl-ecommerce-nl']);

// DHL's parcel networks beside DHL Paket. Their trackers hold parcels under numbers of DHL Paket's shapes that its own
// tracker does not know: Webtrack a mail item to Germany (`UR…DE`), DHL eCommerce Netherlands a `JJD000030` plate. A
// tracking service that shows such a parcel names the network. DHL Express is left out, as services name it for any plate.
const DHL_PARCEL_NETWORKS: ReadonlySet<string> = new Set(['dhl-ecommerce', 'dhl-ecommerce-es', 'dhl-ecommerce-nl', 'dhl-ecommerce-pl', 'dhl-ecommerce-uk']);

/** The one other DHL parcel network a tracking service names for a parcel filed under DHL. DHL's own answers name none. */
function reportedDhlNetwork(reported: unknown): string | undefined {
  if (!Array.isArray(reported)) return undefined;
  const networks = new Set(reported.flatMap((name) => (typeof name === 'string' ? carrierIdFromName(name) ?? [] : []))
    .filter((id) => DHL_PARCEL_NETWORKS.has(id)));
  return networks.size === 1 ? [...networks][0] : undefined;
}

// Carriers that find a parcel by a partner's number alone, though they take an optional input:
// DHL eCommerce Netherlands' postcode only adds the pickup point.
const FOUND_BY_NUMBER_ALONE: ReadonlySet<string> = new Set(['dhl-ecommerce-nl']);

export function hasDirectHandoffAdapter(carrier: string, number: string): boolean {
  if (!isAutomaticCarrier(carrier) || carrierAdapter(carrier) === 'universal') return false;
  if (REFERENCES_LOOKED_UP[carrier]?.(number) === false) return false;
  // Another carrier's inputs are never borrowed, so a required one rules the carrier out, also where the
  // carrier shows its status alone without it: that adds nothing to the history the partner relays.
  if (activeRequirements(carrier, number).some((requirement) => requirement.optional !== true)) return false;
  // A carrier with only an optional input (DPD's postcode) looks parcels up by
  // its own number: hand it a reference of its own shape, never a postal one.
  // A country's post is asked about any post's: it delivers them under the
  // sender's number (PostNL, whose optional postcode covers them).
  return activeRequirements(carrier, number).length === 0
    || FOUND_BY_NUMBER_ALONE.has(carrier)
    || detectCarrierMatch(number).candidates.includes(carrier as CarrierId)
    || (isValidS10TrackingNumber(number) && nationalPostCandidate(CARRIER_DEFINITIONS[carrier as CarrierId]?.countries?.[0]) === carrier);
}

/**
 * Labels of a line into one country, which its importer's page follows from the day they are made to the
 * delivery, while the courier that delivers them there knows them only on arrival: Freightways Global's
 * `PHC` ones for Post Haste in New Zealand.
 */
const IMPORT_LABELS: ReadonlyArray<readonly [country: string, shape: RegExp, carrier: CarrierId]> = [
  ['NZ', /^PHC\d{9}$/, 'freightways-global'],
];

/**
 * The carrier to ask about a reference that several could have issued: of those serving the
 * destination whose rule fits it and whose adapter can look it up, the only one, else the only one
 * number evidence backs, else the only one at home there. iMile's dated waybills, which forwarders
 * name for their parcels to Germany, fit a dozen carriers and one that delivers there. A bare run of
 * up to twelve digits names nobody: too many carriers count that far, and one of them would hold a
 * stranger's parcel under it.
 */
function localReferenceCarrier(origin: string, reference: string, detected: CarrierDetection, country: string | null): string | undefined {
  if (!country || /^\d{1,12}$/.test(reference)) return undefined;
  const importer = IMPORT_LABELS.find(([where, shape]) => where === country && shape.test(reference))?.[2];
  if (importer && importer !== origin) return importer;
  // An overseas territory's post is the one that serves it, whose entry lists its home country alone.
  const post = nationalPostCandidate(country);
  const local = detected.candidates.filter((candidate) => candidate !== origin
    && (candidate === post || CARRIER_DEFINITIONS[candidate]?.countries?.includes(country)) && hasDirectHandoffAdapter(candidate, reference));
  const backed = local.filter((candidate) => detected.preferred.includes(candidate));
  const home = (backed.length ? backed : local).filter((candidate) => CARRIER_DEFINITIONS[candidate]?.countries?.[0] === country);
  return [local, backed, home].find((candidates) => candidates.length === 1)?.[0];
}

/**
 * Propose one confirmation lookup; a candidate never changes the carrier by itself.
 * `countryHint` is the country the parcel is looked up from, which names a
 * postal item's destination for this proposal only when nothing else does.
 */
export function deliveryHandoff(carrier: string, number: string, result: CarrierResult, countryHint?: string | null): DeliveryHandoff | null {
  if (result.delivery_tracking_number != null && (typeof result.delivery_tracking_number !== 'string'
    || !/^[A-Z0-9]{4,40}$/.test(result.delivery_tracking_number))) return null;
  const linked = carrierIdsFromPartnerLinks(
    [result.last_status_text, ...(result.events ?? []).map((event) => event.description)], carrier,
  );
  // A courier known by its copied scans alone does not find the parcel by the number of the carrier that copies them.
  const named = result.delivery_carrier_source === 'scans' && !result.delivery_tracking_number ? undefined : result.delivery_carrier;
  if (!named && linked.length > 1) return null;
  let target: string | undefined = named ?? linked[0];
  let basis: DeliveryHandoff['basis'] = 'partner';
  let reference = result.delivery_tracking_number || number;
  // Melhor Envio names the courier and relays its scans under its own code, which is no number of the courier's.
  if (carrier === 'melhor-envio' && !result.delivery_tracking_number) return null;
  // A label around one of Poste Italiane's parcel codes names Poste whoever follows the parcel
  // under it, and Poste's tracker is asked about the code alone.
  const labelled = posteItalianeLabelCode(reference);
  if (labelled && (!target || target === 'poste-italiane')) {
    if (!target) basis = 'reference';
    target = 'poste-italiane';
    reference = labelled;
  }
  // A JJD plate another DHL network issued names that network by its digits, and DHL Paket's
  // tracker holds no record of it: a parcel filed under DHL with one asks the issuer's tracker.
  if (!target && carrier === 'dhl' && !result.delivery_tracking_number && /^JJD\d/.test(number)) {
    const detected = detectCarrierMatch(number);
    if (detected.confidence === 'high' && PLATES_UNKNOWN_TO_DHL_PAKET.has(detected.carrier)) {
      target = detected.carrier;
      basis = 'reference';
    }
  }
  if (!target && carrier === 'dhl' && !result.delivery_tracking_number) target = reportedDhlNetwork(result.reported_carriers);
  const destination = typeof result.destination_country === 'string' ? result.destination_country
    : typeof result.destination_country_name === 'string' ? result.destination_country_name : undefined;
  // S10 binds the postal identity across borders. Its issuer suffix does not
  // identify the destination operator; try that country's post only when no
  // partner is named, and let the shared progress/freshness checks confirm it.
  // Japan Post and Chunghwa Post do not track `U`-prefixed customs labels.
  // Chronopost names La Poste itself for the other posts' items it scans; it
  // delivers the rest.
  if (!target && isValidS10TrackingNumber(reference) && !OWN_S10_LAYOUTS[carrier]?.test(reference)
    && (carrier !== 'chronopost' || isAnotherPostItemAtChronopost(reference))) {
    // Origins such as An Post name no destination. The recipient of an item
    // from abroad is likely the one looking it up; in the issuer's own
    // country it is more likely the sender. A post's own item under no
    // letter for mail between countries stays at home, wherever it is looked up from,
    // and so does one its record has not shown to leave the country (`LEAVES_COUNTRY`).
    const hint = countryHint?.trim().toUpperCase();
    const domestic = !INTERNATIONAL_S10.test(reference) && nationalPostCandidate(reference.slice(-2)) === carrier;
    const looked = destination === undefined && !domestic && hint && /^[A-Z]{2}$/.test(hint) && hint !== reference.slice(-2)
      && mayGoWhereLookedUp(carrier, result) ? hint : undefined;
    const country = countryCode(destination ?? looked);
    const partner = /^C[A-Z]\d{9}DE$/.test(reference) && country && Object.hasOwn(DHL_PARCEL_PARTNERS, country)
      ? DHL_PARCEL_PARTNERS[country] : undefined;
    // The partner delivers DHL's parcel itself: its own record proposes no post. A network of DHL's
    // delivers it whoever else follows it.
    target = partner && carrier === partner ? undefined
      : partner !== undefined && (carrier === 'dhl' || (partner && DHL_PARCEL_NETWORKS.has(partner))) ? partner ?? undefined
      : nationalPostCandidate(destination ?? looked);
    if ((target === 'japan-post' || target === 'chunghwa-post') && reference.startsWith('U')) target = undefined;
    // EMS Champion Post Algérie's tracker holds the EMS items and parcels other posts send to Algeria, not their registered mail.
    if (target === 'algerie-poste' && !/^[CE]/.test(reference)) target = undefined;
    // Parcelforce is the United Kingdom's EMS operator (https://www.ems.post/en/global-network/ems-operators/ems-uk):
    // EMS from abroad is its to deliver, not Royal Mail's.
    if (target === 'royal-mail' && reference.startsWith('E')) target = 'parcelforce';
    if (target) basis = 'destination';
  }
  // A downstream reference binds the two identities, but does not prove its
  // operator. The carrier whose high-confidence rule claims it may be asked, or
  // the only one it fits that delivers where the parcel goes: its destination,
  // else the country it is looked up from, unless that is the origin's own.
  if (!target && result.delivery_tracking_number) {
    const detected = detectCarrierMatch(reference);
    const hint = countryHint?.trim().toUpperCase();
    const looked = hint && hint !== CARRIER_DEFINITIONS[carrier as CarrierId]?.countries?.[0] ? hint : undefined;
    target = detected.confidence === 'high' ? detected.carrier
      : localReferenceCarrier(carrier, reference, detected, countryCode(destination ?? looked));
    if (target) basis = 'reference';
  }
  // Compatibility with the common AliExpress Swiss letter-post journey. This
  // remains a bounded confirmation lookup, never an automatic carrier choice.
  if (!target && !result.delivery_tracking_number && ['aliexpress', 'intl-post'].includes(carrier)
    && supportsSwissPostHandoff(number) && (!destination || ['ch', 'switzerland'].includes(destination.trim().toLowerCase()))) {
    target = 'swiss-post';
    basis = 'reference';
  }
  // An origin that follows the parcel under its delivery carrier's number has
  // no second reference to name. That carrier delivers where the parcel goes:
  // the one carrier that issues the shape (an S10's issuer does not deliver
  // it), else the only one at home there that the catalog lists beside the
  // origin for the shape, else the one number evidence backs when it delivers
  // there from a home elsewhere: InPost's plates in the United Kingdom.
  if (!target && !result.delivery_tracking_number && followsPartnerNumbers(carrier)) {
    const detected = detectCarrierMatch(number);
    const country = countryCode(destination);
    const issuer = detected.confidence === 'high' && detected.carrier !== carrier && !isValidS10TrackingNumber(number)
      ? detected.carrier : null;
    const beside = detected.candidates.includes(carrier as CarrierId) ? detected.candidates.filter((candidate) => candidate !== carrier) : [];
    const home = beside.filter((candidate) => CARRIER_DEFINITIONS[candidate]?.countries?.[0] === country);
    const local = !country ? []
      : issuer ? [issuer].filter((candidate) => serves(candidate, country))
      : home.length ? home
      : beside.filter((candidate) => detected.preferred.includes(candidate) && CARRIER_DEFINITIONS[candidate]?.countries?.includes(country));
    if (local.length === 1) { target = local[0]; basis = 'reference'; }
  }
  if (!target || target === carrier || !/^[A-Z0-9]{4,40}$/.test(reference)
    || !hasDirectHandoffAdapter(target, reference)) return null;
  return { carrier: target, number: reference, basis };
}

/**
 * The hand-over an answer without history names, proposed as `deliveryHandoff` proposes a result's:
 * the first `NoHistoryError` in the error's `cause` chain that names the delivery carrier or its
 * number (`deliveryCarrier`, `deliveryTrackingNumber`). Null when none does.
 */
export function noHistoryHandoff(carrier: string, number: string, error: unknown, countryHint?: string | null): DeliveryHandoff | null {
  const seen = new Set<unknown>();
  for (let current = error; current instanceof Error && !seen.has(current) && seen.size < 8; current = current.cause) {
    seen.add(current);
    if (!(current instanceof NoHistoryError) || (!current.deliveryCarrier && !current.deliveryTrackingNumber)) continue;
    const { deliveryCarrier, deliveryTrackingNumber } = current;
    return deliveryHandoff(carrier, number, {
      ...(deliveryCarrier ? { delivery_carrier: deliveryCarrier } : {}),
      ...(deliveryTrackingNumber ? { delivery_tracking_number: deliveryTrackingNumber } : {}),
    }, countryHint);
  }
  return null;
}
