/**
 * The carrier catalog, as a consumer reads it.
 *
 * What it is: the `CARRIERS` record derived from the generated catalog, the
 * per-carrier lookups, and the tracking links that follow from catalog data
 * alone (carrier portals, localized URLs).
 * What it is not: no provider I/O, no HTTP, no application or framework code.
 * Everything here is a pure function of the catalog and its arguments.
 */
import { yanwenTrackingUrl } from '../../carriers/yanwen/number.js';
import type { CarrierId } from '../../generated/catalog.js';
import { normalizeTrackingNumber } from '../detection/normalize.js';
import { amazonOrdersUrl, amazonShippingUrl } from './amazon.js';
import { CARRIER_DEFINITIONS } from './definitions.js';
import { colisPrivePostcode } from './postcode.js';
import { standInUrl } from './urls.js';
import type { CarrierDefinition, CarrierInfo, CarrierInputRequirement, TrackingUrlForm } from './types.js';

export * from './types.js';
// By name: `isAutomaticCarrier` and `trackingLinkRules` are the package's own, consumers have the tables.
export {
  activeRequirements, AUTOMATIC_CARRIER_IDS, CARRIER_DEFINITIONS, CARRIER_NAMES, carrierAdapter, carrierDefinition, carrierTimezone, pickupRequirement,
  requiredRequirements,
} from './definitions.js';
export { carrierLinkRules, matchesDomain, TRACKING_LINK_RULES, type TrackingLinkRule } from './linkRules.js';
export * from './amazon.js';

const formPatterns = new WeakMap<TrackingUrlForm, RegExp>();

/** A form's pattern, compiled once per form. */
function formPattern(form: TrackingUrlForm): RegExp {
  let pattern = formPatterns.get(form);
  if (!pattern) {
    pattern = new RegExp(form.pattern);
    formPatterns.set(form, pattern);
  }
  return pattern;
}

/** The carrier's first form that the normalized number fits (`trackingUrlForms`). */
function trackingUrlForm(carrierId: CarrierId, normalized: string): TrackingUrlForm | undefined {
  return CARRIER_DEFINITIONS[carrierId]?.trackingUrlForms?.find((form) => formPattern(form).test(normalized));
}

/** The number as the form's page takes it. */
function formNumber(form: TrackingUrlForm, normalized: string): string {
  const number = form.number === undefined ? normalized : normalized.replace(formPattern(form), form.number);
  return form.lowercase ? number.toLowerCase() : number;
}

/** Carrier-specific printed identifiers expected by the official portal. */
export function trackingNumberForLink(carrierId: CarrierId, raw: string): string {
  const normalized = normalizeTrackingNumber(raw);
  const form = trackingUrlForm(carrierId, normalized);
  return form ? formNumber(form, normalized) : raw;
}

/**
 * Build a carrier's portal link factory from its catalog templates and `trackingUrlForms`. Given the delivery postcode,
 * it links the page that has the postcode filled in, where the carrier has one (`postcodeTemplate`). The links that
 * catalog data does not give, Amazon's, Yanwen's and Colis Privé's with a postcode, are built here.
 */
export function trackingLink(carrierId: CarrierId, template: string | undefined, postcodeTemplate?: string) {
  if (carrierId === 'amazon-logistics') return amazonOrdersUrl;
  if (carrierId === 'amazon-shipping') return amazonShippingUrl;
  if (!template) return undefined;
  // Yanwen's page shows a parcel only under the signature its form makes; without it, it is the form with the number in it.
  if (carrierId === 'yanwen') return (trackingNumber: string) => yanwenTrackingUrl(normalizeTrackingNumber(trackingNumber));
  return (trackingNumber: string, postcode?: string) => {
    const normalized = normalizeTrackingNumber(trackingNumber);
    const form = trackingUrlForm(carrierId, normalized);
    // Colis Privé's page takes the postcode at the end of a 12-character number, without a space or a
    // country's second letter. A longer number carries its own.
    const code = carrierId === 'colis-prive'
      ? /^[A-Z0-9]{12}$/.test(normalized) && colisPrivePostcode(postcode ?? '')
      : postcode?.trim();
    const page = form?.url ?? (postcodeTemplate && code ? postcodeTemplate.replaceAll('{postcode}', encodeURIComponent(code)) : template);
    // FedEx Poland's link names the number twice: as the shipment listed and as the one looked up.
    return page.replaceAll('{trackingNumber}', encodeURIComponent(form ? formNumber(form, normalized) : trackingNumber));
  };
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

const readCarriers = new Map<CarrierId, CarrierInfo>();

/** One carrier of `CARRIERS`, built when it is first read: a page shows a few of the thousands. */
function readCarrier(id: CarrierId): CarrierInfo {
  let carrier = readCarriers.get(id);
  if (!carrier) {
    carrier = builtCarrierInfo(id, CARRIER_DEFINITIONS[id]);
    readCarriers.set(id, carrier);
  }
  return carrier;
}

/** Every carrier, for consumers that walk them all: a browser bundle that reads neither table leaves out the building. */
export const CARRIERS: Record<CarrierId, CarrierInfo> = /* @__PURE__ */ (() =>
  Object.fromEntries((Object.keys(CARRIER_DEFINITIONS) as CarrierId[]).map((id) => [id, readCarrier(id)])))() as Record<CarrierId, CarrierInfo>;

export function carrierInfo(id: CarrierId, locale?: string): CarrierInfo {
  const carrier = readCarrier(Object.hasOwn(CARRIER_DEFINITIONS, id) ? id : 'unknown');
  const name = locale ? CARRIER_DEFINITIONS[carrier.id].displayNames?.[locale] : undefined;
  return name ? { ...carrier, name } : carrier;
}

export const SELECTABLE_CARRIERS: CarrierInfo[] = /* @__PURE__ */ (() =>
  Object.values(CARRIERS).filter((carrier) => carrier.capabilities.selectable))();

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
  return readCarrier(carrierId).capabilities.tracking.requirements.filter(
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
  return readCarrier(carrierId).capabilities.tracking.mode === 'automatic';
}

const PAGE_LOCALES = ['en', 'de', 'fr', 'it', 'es', 'pt', 'pl'];

/**
 * Point a carrier portal at the reader's language when the site supports it: by its `pageLanguages`, where a language
 * the site lacks opens its English page if it has one.
 */
export function localizedCarrierUrl(
  carrierId: CarrierId,
  url: string,
  locale?: string,
): string {
  if (!locale || !PAGE_LOCALES.includes(locale)) return url;
  try {
    const localizedUrl = new URL(url);
    if (carrierId === 'swiss-post') {
      localizedUrl.searchParams.set('lang', ['en', 'de', 'fr', 'it'].includes(locale) ? locale : 'en');
    } else if (localizedUrl.hostname === 't.17track.net') {
      localizedUrl.pathname = localizedUrl.pathname.replace(/^\/[a-z]{2}(?=\/|$)/i, `/${locale}`);
    } else {
      return (CARRIER_DEFINITIONS[carrierId]?.pageLanguages ?? []).reduce((link, parts) => {
        const written = Object.values(parts).find((part) => link.includes(part));
        const wanted = parts[locale] ?? parts.en;
        return written && wanted ? link.replace(written, () => wanted) : link;
      }, url);
    }
    return localizedUrl.toString();
  } catch {
    return url;
  }
}
