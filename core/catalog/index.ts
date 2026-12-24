/**
 * The carrier catalog, as a consumer reads it.
 *
 * What it is: the `CARRIERS` record derived from the generated catalog, the
 * per-carrier lookups, and the tracking links that follow from catalog data
 * alone (carrier portals, localized URLs).
 * What it is not: no provider I/O, no HTTP, no application or framework code.
 * Everything here is a pure function of the catalog and its arguments.
 */
import { borderExpressBarcodeConsignment } from '../../carriers/border-express/number.js';
import { brtTrackingUrl } from '../../carriers/brt/number.js';
import { cdlRequestNumber } from '../../carriers/cdl/number.js';
import { correoArgentinoItemUrl } from '../../carriers/correo-argentino/number.js';
import { normalizeDexPkNumber } from '../../carriers/dex-pk/number.js';
import { DJOULDE_LAYOUT, djouldeNumber } from '../../carriers/djoulde-group/number.js';
import { ecoscootingReference } from '../../carriers/ecoscooting/number.js';
import { FLIPPOST_ONE_LAYOUT, flippostWaybills } from '../../carriers/flippost/number.js';
import { forzaPieceGuide } from '../../carriers/forza-delivery/number.js';
import { fsqhWaybill } from '../../carriers/fsqh/number.js';
import { normalizeGogoXpressNumber } from '../../carriers/gogo-xpress/number.js';
import { HABA_LAYOUT, habaNumber } from '../../carriers/haba-trans/number.js';
import { inpostUkTrackingUrl } from '../../carriers/inpost/number.js';
import { THAI_WAYBILL, thaiTrackingUrl } from '../../carriers/j-and-t/number.js';
import { jdBoxWaybill } from '../../carriers/jd-logistics/number.js';
import { KHAZENLY_LAYOUT, normalizeKhazenlyNumber } from '../../carriers/khazenly/number.js';
import { isTrackYourParcelNumber, TRACK_YOUR_PARCEL_PAGE } from '../../carriers/maersk-ecommerce/number.js';
import { MHI_LAYOUT, mhiPrintedNumber } from '../../carriers/mhi/number.js';
import { NOEST_LAYOUT, noestRequestNumber } from '../../carriers/noest/number.js';
import { orianSearchKey } from '../../carriers/orian/number.js';
import { ozonPosting } from '../../carriers/ozon-logistics/number.js';
import { normalizePackManNumber } from '../../carriers/pack-man/number.js';
import { PAPERFLY_LAYOUT, paperflyRequestNumber } from '../../carriers/paperfly/number.js';
import { senpexId } from '../../carriers/senpex/number.js';
import { PDS_DIRECT_BARE_GUID, pdsDirectReference } from '../../carriers/pds-direct/number.js';
import { SPEDIAMO_LAYOUT, spediamoRequestCode } from '../../carriers/spediamo/number.js';
import { normalizeCourierGuyNumber } from '../../carriers/the-courier-guy/number.js';
import { tforceParsPro } from '../../carriers/tforce-freight/number.js';
import { normalizeTntItalyNumber } from '../../carriers/tnt-it/number.js';
import { ZR_EXPRESS_LAYOUT, zrExpressRequestNumber } from '../../carriers/zr-express/number.js';
import { postlogisticsIdentifier } from '../../carriers/postlogistics/number.js';
import { normalizeNumber as rhenusItalyNumber, RHENUS_IT_HOME_LAYOUT } from '../../carriers/rhenus-it/number.js';
import { normalizeNumber as swayNumber, SWAY_RESTORED_LAYOUT } from '../../carriers/sway/number.js';
import { normalizeUpayaNumber, UPAYA_LAYOUT } from '../../carriers/upaya/number.js';
import { X_EXPRESS_RS_LAYOUT, xExpressRsRequestNumber } from '../../carriers/x-express-rs/number.js';
import { YANDEX_DELIVERY_LAYOUT, yandexDeliveryRequestNumber } from '../../carriers/yandex-delivery/number.js';
import { yanwenTrackingUrl } from '../../carriers/yanwen/number.js';
import type { CarrierId } from '../../generated/catalog.js';
import { regionalGofoRequestNumber } from '../detection/gofo.js';
import { isMondialRelayBarcodeHead, isValidMondialRelayBarcode } from '../detection/mondialRelay.js';
import { ninjaVanTrackingUrl } from '../detection/ninjaVan.js';
import { normalizeTrackingNumber } from '../detection/normalize.js';
import { amazonOrdersUrl, amazonShippingUrl } from './amazon.js';
import { CARRIER_DEFINITIONS } from './definitions.js';
import { colisPrivePostcode } from './postcode.js';
import { standInUrl } from './urls.js';
import type { CarrierDefinition, CarrierInfo, CarrierInputRequirement } from './types.js';

export * from './types.js';
export * from './definitions.js';
export * from './linkRules.js';
export * from './amazon.js';

/**
 * Carriers that print a number with separators and whose page looks it up as its address writes it, though a
 * number is kept without them: each layout as it is kept, and as it is printed.
 */
const PRINTED_FORMS: ReadonlyArray<readonly [carrier: CarrierId, kept: RegExp, printed: string]> = [
  ['aqx-logistics', /^HF([0-9A-F]{8})$/, 'HF-$1'],
  ['bjs-home-delivery', /^(B\d{7})(\d{4})$/, '$1-$2'],
  ['e24metro-ca', /^([0-9A-F]{6})([0-9A-F]{8})$/, '$1-$2'],
  ['energia-tk', /^(\d{3,4})(\d{7}R?)$/, '$1-$2'],
  ['global-express-tz', /^GEL(\d{4})(\d{6})$/, 'GEL-$1-$2'],
  ['gtl-goto', /^TKGTL([0-9A-Z]{11})$/, 'TKGTL-$1'],
  ['intex-paketdienst', /^(\d{7})(\d)$/, '$1-$2'],
  // Two letters, three digits, a date and four digits.
  ['joom-logistics', /^([A-Z]{2}\d{3})(\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(\d{4})$/, '$1-$2-$3'],
  ['mbe-es', /^(ES\d{4})([0-9A-Z]{2})([0-9A-Z]{10})$/, '$1-$2-$3'],
  ['mbe-hr', /^(HR\d{4})([0-9A-Z]{2})([0-9A-Z]{10})$/, '$1-$2-$3'],
  ['mbe-it', /^(IT\d{4})([0-9A-Z]{2})([0-9A-Z]{10})$/, '$1-$2-$3'],
  ['olva-courier', /^ALI(OLVA\d{8})$/, 'ALI-$1'],
  // Ten digits are two, four and four on a waybill; archived lookups also show nine and a check digit.
  ['pony-express', /^(\d{2})(\d{4})(\d{4})$/, '$1-$2-$3'],
  ['pony-express', /^(RU\d{6})(\d{6})$/, '$1-$2'],
  ['sapx-express', /^TKP01([A-Z0-9]{8})$/, 'TKP01-$1'],
  ['tas-courier', /^V(\d{6,10})$/, 'V-$1'],
];

/** Carrier-specific printed identifiers expected by the official portal. */
export function trackingNumberForLink(carrierId: CarrierId, raw: string): string {
  const normalized = normalizeTrackingNumber(raw);
  // DEX Pakistan finds its reference only with the official hyphen after PK.
  if (carrierId === 'dex-pk' && /^PKDEX\d{9}$/.test(normalized)) return normalizeDexPkNumber(normalized);
  if (carrierId === 'mondial-relay' && (isValidMondialRelayBarcode(normalized) || isMondialRelayBarcodeHead(normalized))) return normalized.slice(0, 12);
  if (carrierId === 'c-chez-vous') {
    const composite = /^([A-Z0-9]{11})(\d{5})$/.exec(normalized);
    if (composite) return `${composite[1]}--${composite[2]}`;
  }
  if (carrierId === 'the-courier-guy') {
    const product = /^(DD|LD)([A-Z0-9]{6})$/.exec(normalized);
    if (product) return normalizeCourierGuyNumber(normalized);
  }
  if (carrierId === 'postlogistics') return postlogisticsIdentifier(raw);
  // Senpex's page finds a GUID only with its hyphens, and a tracking code in lower case.
  if (carrierId === 'senpex') return senpexId(normalized) ?? raw;
  if (carrierId === 'ozon-logistics') return ozonPosting(raw) ?? raw;
  // CDL's page finds an order number only with the hyphen before its last digit.
  if (carrierId === 'cdl' && /^\d{10}$/.test(normalized)) return cdlRequestNumber(normalized);
  // Orian's page finds a house number only with the hyphen before its last digit.
  if (carrierId === 'orian' && /^\d{10}$/.test(normalized)) return orianSearchKey(normalized);
  // ASAP Couriers' page, which holds Pack-Man's vouchers, finds one only with the hyphen after its letter.
  if ((carrierId === 'pack-man' || carrierId === 'asap-couriers') && /^[A-Z]\d{8}$/.test(normalized)) return normalizePackManNumber(normalized);
  // GoGo Xpress's page finds a number only in its three hyphenated groups of four.
  if (carrierId === 'gogo-xpress' && /^(?=\d*[A-Z])[A-Z0-9]{12}$/.test(normalized)) return normalizeGogoXpressNumber(normalized);
  // ZR Express's page finds a number only with a dash between its three blocks.
  if (carrierId === 'zr-express' && ZR_EXPRESS_LAYOUT.test(normalized)) return zrExpressRequestNumber(normalized);
  // MHI's tracker finds a P series number only with its label's dashes.
  if (carrierId === 'mhi' && MHI_LAYOUT.test(normalized)) return mhiPrintedNumber(normalized);
  // NOEST's page finds a number only in capitals with a hyphen between its three blocks.
  if (carrierId === 'noest' && NOEST_LAYOUT.test(normalized)) return noestRequestNumber(normalized);
  // Khazenly's service finds an order only with the hyphens around its shop code.
  if (carrierId === 'khazenly' && KHAZENLY_LAYOUT.test(normalized)) return normalizeKhazenlyNumber(normalized);
  // Paperfly's page finds a number only with the hyphens between its parts.
  if (carrierId === 'paperfly' && PAPERFLY_LAYOUT.test(normalized)) return paperflyRequestNumber(normalized);
  // Spediamo's tracker finds a code only in its four hyphenated groups.
  if (carrierId === 'spediamo' && SPEDIAMO_LAYOUT.test(normalized)) return spediamoRequestCode(normalized);
  // PDS Direct's tracking links carry a GUID with its hyphens.
  if (carrierId === 'pds-direct' && PDS_DIRECT_BARE_GUID.test(normalized)) return pdsDirectReference(normalized);
  // Paxel's form submits the printed AWB, including its dot and hyphens.
  if (carrierId === 'paxel') {
    if (/^TSPX\d{11}$/.test(normalized)) return 'TSPX-' + normalized.slice(4);
    const awb = /^EM([A-Z0-9]{10})(20\d{6})(\d)([A-Z0-9]{6})$/.exec(normalized);
    if (awb) return `EM.${awb[1]}-${awb[2]}-${awb[3]}-${awb[4]}`;
  }
  if (carrierId === 'gofo-fr') return regionalGofoRequestNumber(normalized);
  // Border Express's tracker takes a consignment, not the barcode of one of its units.
  if (carrierId === 'border-express') return borderExpressBarcodeConsignment(normalized) ?? raw;
  // JD's page finds a waybill, not the number of one of its boxes.
  if (carrierId === 'jd-logistics') return jdBoxWaybill(normalized) ?? raw;
  // Forza's page finds a guía only without the 1 a piece carries after its eight digits.
  if (carrierId === 'forza-delivery') return forzaPieceGuide(normalized) ?? raw;
  // TForce Freight's page takes a PRO, which a PARS number for the Canadian border carries after 2205.
  if (carrierId === 'tforce-freight') return tforceParsPro(normalized) ?? raw;
  // tnt.com's page takes a consignment's nine digits, without the GE and WW a label can print around them.
  if (carrierId === 'tnt' && /^GE\d{9}WW$/.test(normalized)) return normalized.slice(2, 11);
  // tnt.it's tracker finds a waybill only without the check digit its label prints after a dash.
  if (carrierId === 'tnt-it' && /^[A-Z]{2}\d{9}$/.test(normalized)) return normalizeTntItalyNumber(normalized);
  // Upaya's page finds a code only in capitals with the hyphen before its last seven digits.
  if (carrierId === 'upaya' && UPAYA_LAYOUT.test(normalized)) return normalizeUpayaNumber(normalized);
  // Flip Post prints its waybills with dashes, and its tracking API finds one only with them, so a
  // link gives seven or nine digits their dashes. Eight digits fit two layouts and stay as given.
  if (carrierId === 'flippost' && FLIPPOST_ONE_LAYOUT.test(normalized)) return flippostWaybills(normalized)[0]!;
  // Yandex Delivery's page finds an LO number only with the hyphen after LO.
  if (carrierId === 'yandex-delivery' && YANDEX_DELIVERY_LAYOUT.test(normalized)) return yandexDeliveryRequestNumber(normalized);
  // Ecoscooting's page finds a Cainiao reference only with its CN.
  if (carrierId === 'ecoscooting' && ecoscootingReference(normalized) !== normalized) return ecoscootingReference(normalized);
  // Foshan Qianhe's tracker finds a waybill only with its FS.
  if (carrierId === 'fsqh') return fsqhWaybill(raw);
  // Rhenus Italia's page finds a home-delivery number only with the hyphen before its suffix.
  if (carrierId === 'rhenus-it' && RHENUS_IT_HOME_LAYOUT.test(normalized)) return rhenusItalyNumber(normalized);
  // Sway's tracker finds an SWY number only with its hyphen, and an older Swyft id only in lowercase.
  if (carrierId === 'sway' && SWAY_RESTORED_LAYOUT.test(normalized)) return swayNumber(normalized);
  // X Express Serbia's tracker finds a shipment number only with the hyphen after its first two digits.
  if (carrierId === 'x-express-rs' && X_EXPRESS_RS_LAYOUT.test(normalized)) return xExpressRsRequestNumber(normalized);
  // Djoulde Group's page finds a number only with the hyphens after DJG and the year.
  if (carrierId === 'djoulde-group' && DJOULDE_LAYOUT.test(normalized)) return djouldeNumber(normalized);
  // Haba Trans Logistique's tracker finds a number only with the hyphens after HTL and the year.
  if (carrierId === 'haba-trans' && HABA_LAYOUT.test(normalized)) return habaNumber(normalized);
  // Moova's page finds a UUID only in lower case with its hyphens.
  if (carrierId === 'moova' && /^[0-9A-F]{32}$/.test(normalized)) return normalized.toLowerCase().replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
  const form = PRINTED_FORMS.find(([carrier, kept]) => carrier === carrierId && kept.test(normalized));
  if (form) return normalized.replace(form[1], form[2]);
  return raw;
}

/**
 * Build a carrier's portal link factory from its catalog templates. Given the delivery postcode, it links the page
 * that has the postcode filled in, where the carrier has one (`postcodeTemplate`).
 */
export function trackingLink(carrierId: CarrierId, template: string | undefined, postcodeTemplate?: string) {
  if (carrierId === 'amazon-logistics') return amazonOrdersUrl;
  if (carrierId === 'amazon-shipping') return amazonShippingUrl;
  if (carrierId === 'ninja-van') return ninjaVanTrackingUrl;
  if (!template) return undefined;
  // FedEx Poland's link names the number twice: as the shipment listed and as the one looked up.
  const link = (trackingNumber: string, postcode?: string) => {
    const code = postcode?.trim();
    return (postcodeTemplate && code ? postcodeTemplate.replaceAll('{postcode}', encodeURIComponent(code)) : template).replaceAll(
      '{trackingNumber}',
      encodeURIComponent(trackingNumberForLink(carrierId, trackingNumber)),
    );
  };
  if (carrierId === 'inpost') {
    return (trackingNumber: string, postcode?: string) => inpostUkTrackingUrl(trackingNumber) ?? link(trackingNumber, postcode);
  }
  // BRT's page of a BRTcode knows neither its shipment numbers nor its parcel IDs, which have a page of their own.
  if (carrierId === 'brt') return (trackingNumber: string) => brtTrackingUrl(normalizeTrackingNumber(trackingNumber)) ?? link(trackingNumber);
  // Correo Argentino's form for shops' references knows no item code, which has a form of its own.
  if (carrierId === 'correo-argentino') {
    return (trackingNumber: string) => correoArgentinoItemUrl(normalizeTrackingNumber(trackingNumber)) ?? link(trackingNumber);
  }
  // EURODIS's address takes a barcode; a shipment number is only posted from its form.
  if (carrierId === 'eurodis') {
    return (trackingNumber: string) => (/^\d{13}$/.test(normalizeTrackingNumber(trackingNumber))
      ? 'https://eurodis.com/track-trace' : link(trackingNumber));
  }
  // Colis Privé's page takes the postcode at the end of a 12-character number, without a space or a
  // country's second letter. A longer number carries its own.
  if (carrierId === 'colis-prive') {
    return (trackingNumber: string, postcode?: string) => link(trackingNumber,
      /^[A-Z0-9]{12}$/.test(normalizeTrackingNumber(trackingNumber)) ? colisPrivePostcode(postcode ?? '') ?? undefined : undefined);
  }
  // Maersk's page knows none of TrackYourParcel's numbers, whose own page opens on its form.
  if (carrierId === 'maersk-ecommerce') {
    return (trackingNumber: string, postcode?: string) => (isTrackYourParcelNumber(normalizeTrackingNumber(trackingNumber))
      ? TRACK_YOUR_PARCEL_PAGE : link(trackingNumber, postcode));
  }
  // Yanwen's page shows a parcel only under the signature its form makes; without it, it is the form with the number in it.
  if (carrierId === 'yanwen') return (trackingNumber: string) => yanwenTrackingUrl(normalizeTrackingNumber(trackingNumber));
  // J&T's page is the Philippine one, which knows none of J&T Thailand's waybills.
  if (carrierId === 'j-and-t') {
    return (trackingNumber: string, postcode?: string) => {
      const waybill = normalizeTrackingNumber(trackingNumber);
      return THAI_WAYBILL.test(waybill) ? thaiTrackingUrl(waybill) : link(trackingNumber, postcode);
    };
  }
  return link;
}

function hiddenLeg(pattern: string | undefined) {
  if (!pattern) return undefined;
  const numbers = new RegExp(pattern);
  return (trackingNumber: string) => numbers.test(normalizeTrackingNumber(trackingNumber));
}

function builtCarrierInfo(id: CarrierId, carrier: CarrierDefinition): CarrierInfo {
  return {
    id,
    name: carrier.displayName,
    aliases: carrier.aliases ?? [],
    countries: carrier.countries ?? [],
    trackingSiteName: carrier.trackingSiteName,
    color: carrier.color,
    trackingUrl: trackingLink(id, carrier.trackingUrlTemplate, carrier.postcodeTrackingUrlTemplate),
    trackingSearchUrl: carrier.trackingSearchUrl,
    helpUrl: carrier.helpUrl,
    hidesDestinationLeg: hiddenLeg(carrier.hidesDestinationLeg),
    noOfficialPage: carrier.noOfficialPage,
    capabilities: {
      tracking: {
        mode: carrier.tracking.mode,
        adapter: carrier.tracking.adapter,
        requirements: [...(carrier.tracking.requirements ?? [])],
      },
      selectable: carrier.selectable,
      timezone: carrier.timezone,
    },
  };
}

export const CARRIERS = Object.fromEntries(
  Object.entries(CARRIER_DEFINITIONS).map(([id, carrier]) => [
    id,
    builtCarrierInfo(id as CarrierId, carrier),
  ]),
) as Record<CarrierId, CarrierInfo>;

export function carrierInfo(id: CarrierId, locale?: string): CarrierInfo {
  const carrier = CARRIERS[id] ?? CARRIERS.unknown;
  const name = locale ? CARRIER_DEFINITIONS[carrier.id].displayNames?.[locale] : undefined;
  return name ? { ...carrier, name } : carrier;
}

export const SELECTABLE_CARRIERS = Object.values(CARRIERS).filter(
  (carrier) => carrier.capabilities.selectable,
);

const numberPatterns = new WeakMap<object, RegExp>();
const valuePatterns = new WeakMap<object, RegExp>();

/** A requirement's pattern, compiled once per requirement. */
function requirementPattern(cache: WeakMap<object, RegExp>, requirement: object, source: string): RegExp {
  let pattern = cache.get(requirement);
  if (!pattern) {
    pattern = new RegExp(source);
    cache.set(requirement, pattern);
  }
  return pattern;
}

/**
 * The requirements a form shows for one number, matched unanchored. With the link the parcel came from or is kept with,
 * an input that link stands for is left out, as the postcode is beside a Mondial Relay link with the shop's brand.
 */
export function carrierRequirements(
  carrierId: CarrierId,
  trackingNumber: string,
  trackingUrl = '',
): CarrierInputRequirement[] {
  const normalized = normalizeTrackingNumber(trackingNumber);
  return CARRIERS[carrierId].capabilities.tracking.requirements.filter(
    (requirement) =>
      (!requirement.whenTrackingNumber
        || requirementPattern(numberPatterns, requirement, requirement.whenTrackingNumber).test(normalized))
      && !(trackingUrl && requirement.replacedByUrl && standInUrl(requirement.replacedByUrl, trackingUrl, normalized)),
  );
}

/**
 * Whether a form value lets the parcel be saved: blank passes only for an
 * optional input, and a value that is typed must still match the pattern.
 */
export function requirementSatisfied(
  requirement: Pick<CarrierInputRequirement, 'optional' | 'pattern'>,
  raw: string,
): boolean {
  const value = raw.trim();
  if (!value) return requirement.optional === true;
  return !requirement.pattern || requirementPattern(valuePatterns, requirement, requirement.pattern).test(value);
}

export function tracksAutomatically(carrierId: CarrierId): boolean {
  return CARRIERS[carrierId].capabilities.tracking.mode === 'automatic';
}

/** Point a carrier portal at the reader's language when the site supports it. */
export function localizedCarrierUrl(
  carrierId: CarrierId,
  url: string,
  locale?: string,
): string {
  if (!locale || !['en', 'de', 'fr', 'it', 'es', 'pt', 'pl'].includes(locale)) return url;
  try {
    const localizedUrl = new URL(url);
    if (carrierId === 'swiss-post') {
      localizedUrl.searchParams.set('lang', ['en', 'de', 'fr', 'it'].includes(locale) ? locale : 'en');
    } else if (localizedUrl.hostname === 't.17track.net' || localizedUrl.hostname === 'parcelsapp.com') {
      // Parcels supports Spanish and Portuguese, but has no Polish page.
      const siteLocale = localizedUrl.hostname === 'parcelsapp.com' && locale === 'pl' ? 'en' : locale;
      localizedUrl.pathname = localizedUrl.pathname.replace(/^\/[a-z]{2}(?=\/|$)/i, `/${siteLocale}`);
    } else {
      return url;
    }
    return localizedUrl.toString();
  } catch {
    return url;
  }
}
