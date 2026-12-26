/** Validate parcel credentials against the catalog and pure carrier URL validators. */
import { activeRequirements, carrierDefinition, type CarrierRequirementRule, pickupRequirement } from './index.js';
import type { CarrierId } from '../../generated/catalog.js';
import type { CarrierInputField, CarrierInputValidator } from './types.js';
import { isValidMondialRelayBarcode, normalizeTrackingNumber } from '../detection/index.js';
import { CARRIER_DEFINITIONS } from './definitions.js';
import { validateDachserTrackingUrl } from './urls.js';
import { validatePlanzerDeliveryUrl, validatePlanzerSharedUrl } from './urls.js';
import { validateInstaboxTrackingUrl } from './urls.js';
import { validateBudbeeTrackingUrl } from './urls.js';
import { validateTruskTrackingUrl } from './urls.js';
import { SEVEN_HOURS_HOST, STEADFAST_HOST, validateSevenHoursTrackingUrl } from './urls.js';
import { validatePickupMtaaniTrackingUrl } from './urls.js';
import { validateSteadfastTrackingUrl } from './urls.js';
import { validateFreightwaysTrackingUrl } from './urls.js';
import { validateAmazonShareUrl, validateTemuShareUrl } from './urls.js';
import { validateMendrixTrackingUrl } from './urls.js';
import { readTransOFlexTrackingUrl, transOFlexAddressUrl, validateTransOFlexTrackingUrl } from './urls.js';
import { standInUrl } from './urls.js';
import { validateTrackYourParcelUrl } from './urls.js';
import { houseNumberText } from './houseNumber.js';
import { carrierLinkRules, matchesDomain } from './linkRules.js';
import { DELIVERY_POSTCODE, colisPrivePostcode, deliveryPostcodeText } from './postcode.js';

export {
  AUTOMATIC_CARRIER_IDS,
  CARRIER_NAMES,
  activeRequirements,
  carrierAdapter,
  carrierDefinition,
  carrierTimezone,
  pickupRequirement,
  requiredRequirements,
} from './index.js';
export {
  isValidS10TrackingNumber,
  supportsSwissPostHandoff,
} from '../detection/index.js';

/**
 * Older clients may still supply a postcode for Mondial Relay numbers that
 * need none: label barcodes, their 14-digit heads and the 10- and 12-digit forms. It is validated
 * when present, while they work without one.
 */
function mondialWithoutPostcode(carrierId: string, trackingNumber: string): boolean {
  return carrierId === 'mondial-relay' && /^(?:\d{10}|\d{12}|\d{14}|\d{26})$/.test(trackingNumber);
}

/** Whether the carrier reads a delivery postcode for this number: required, optional, or for the place where the parcel waits. */
export function carrierTakesPostcode(carrierId: string, trackingNumber: string): boolean {
  return mondialWithoutPostcode(carrierId, trackingNumber)
    || activeRequirements(carrierId, trackingNumber).some((item) => item.field === 'postcode')
    || pickupRequirement(carrierId, trackingNumber)?.field === 'postcode';
}

/** Whether the carrier reads the last digits of a phone number for this number. */
export function carrierTakesPhoneDigits(carrierId: string, trackingNumber: string): boolean {
  return activeRequirements(carrierId, trackingNumber).some((item) => item.field === 'phoneDigits');
}

/** Whether the carrier reads the delivery address's house number for this number. */
export function carrierTakesHouseNumber(carrierId: string, trackingNumber: string): boolean {
  return activeRequirements(carrierId, trackingNumber).some((item) => item.field === 'houseNumber');
}

/** A capability URL as its validator keeps it, or undefined for a validator of another input. */
function capabilityUrl(validator: CarrierInputValidator, value: string, trackingNumber: string, carrierId: string): string | undefined {
  switch (validator) {
    case 'planzerSharedUrl': return validatePlanzerSharedUrl(value, trackingNumber);
    case 'planzerDeliveryUrl': return validatePlanzerDeliveryUrl(value, trackingNumber);
    case 'dachserCapabilityUrl': return validateDachserTrackingUrl(value, trackingNumber);
    case 'instaboxCapabilityUrl': return validateInstaboxTrackingUrl(value, trackingNumber);
    case 'budbeeCapabilityUrl': return validateBudbeeTrackingUrl(value, trackingNumber);
    case 'truskCapabilityUrl': return validateTruskTrackingUrl(value, trackingNumber);
    case 'sevenHoursCapabilityUrl': return validateSevenHoursTrackingUrl(value, trackingNumber);
    case 'pickupMtaaniCapabilityUrl': return validatePickupMtaaniTrackingUrl(value, trackingNumber);
    case 'steadfastCapabilityUrl': return validateSteadfastTrackingUrl(value, trackingNumber);
    case 'freightwaysCapabilityUrl': return validateFreightwaysTrackingUrl(value, trackingNumber, carrierId);
    case 'amazonShareUrl': return validateAmazonShareUrl(value, trackingNumber);
    case 'temuShareUrl': return validateTemuShareUrl(value);
    case 'mendrixCapabilityUrl': return validateMendrixTrackingUrl(value, trackingNumber, carrierId);
    case 'transOFlexCapabilityUrl': return validateTransOFlexTrackingUrl(value, trackingNumber);
    case 'trackYourParcelUrl': return validateTrackYourParcelUrl(value, trackingNumber);
    default: return undefined;
  }
}

/**
 * A URL checked as the capability URL the carrier takes for this number: the URL as it is kept,
 * or null when the carrier takes none for the number. A URL that fails the check throws a TypeError.
 */
export function carrierCapabilityUrl(carrierId: string, trackingNumber: string, url: string): string | null {
  const requirements = activeRequirements(carrierId, trackingNumber);
  const requirement = requirements.find((item) => item.field === 'trackingUrl');
  if (requirement) return capabilityUrl(requirement.validator, url, trackingNumber, carrierId) ?? null;
  const replaced = requirements.find((item) => item.replacedByUrl);
  return replaced ? standInUrl(replaced.replacedByUrl!, url, trackingNumber) : null;
}

/**
 * Whether the URL is on the site of a carrier whose links can stand for another input. Such a link is an extra: one
 * that stands for nothing, such as Mondial Relay's without the shop's brand, is left out rather than refused.
 */
function isStandInSite(carrierId: string, url: string): boolean {
  if (!URL.canParse(url) || !carrierDefinition(carrierId).tracking.requirements?.some((item) => item.replacedByUrl)) return false;
  const { hostname } = new URL(url);
  return carrierLinkRules(carrierId as CarrierId).some((rule) => rule.domains.some((domain) => matchesDomain(hostname, domain)));
}

/** The capability URL a carrier's validator would take, built from the id alone; undefined when the id cannot make it. */
function typedCapabilityUrl(validator: CarrierInputValidator, id: string): string | undefined {
  switch (validator) {
    case 'sevenHoursCapabilityUrl': return `https://${SEVEN_HOURS_HOST}/tracking/?objectId=${encodeURIComponent(id)}`;
    case 'truskCapabilityUrl': return `https://track.trusk.com/${encodeURIComponent(id)}`;
    case 'steadfastCapabilityUrl': return `https://${STEADFAST_HOST}/tl/${encodeURIComponent(id)}`;
    default: return undefined;
  }
}

/**
 * The tracking link a carrier's lookup reads an id's letter case from, built from the id as the reader typed it and
 * checked by the carrier's own validator: 7 Hours Express's, Trusk's and Steadfast's, whose trackers match the case
 * that the stored number, in capitals, loses. Null for a carrier that builds none, or an id its link cannot name.
 */
export function capabilityUrlFromTyped(carrierId: string, typed: string): string | null {
  const id = typed.trim();
  if (!Object.hasOwn(CARRIER_DEFINITIONS, carrierId) || !id) return null;
  const number = normalizeTrackingNumber(id);
  const requirement = activeRequirements(carrierId, number).find((item) => item.field === 'trackingUrl');
  const url = requirement && typedCapabilityUrl(requirement.validator, id);
  if (!url) return null;
  try {
    return capabilityUrl(requirement.validator, url, number, carrierId) ?? null;
  } catch {
    return null;
  }
}

/** The delivery postcode and house number a tracking link carries; an empty one is missing. */
export interface LinkAddress {
  postcode: string;
  houseNumber: string;
}

/** Whether the carrier takes, for this number, a link that carries the delivery address its lookup needs (`capabilityUrlFromAddress`). */
export function capabilityUrlTakesAddress(carrierId: string, trackingNumber: string): boolean {
  return Object.hasOwn(CARRIER_DEFINITIONS, carrierId)
    && activeRequirements(carrierId, trackingNumber).some((item) => item.validator === 'transOFlexCapabilityUrl');
}

/**
 * The tracking link that carries a typed delivery postcode and house number to the carrier's lookup, for a caller that
 * keeps the link alone: trans-o-flex's, as shippers send it. Null for a carrier whose links carry no address, and for
 * an address that is not complete. The link is as private as the address in it.
 */
export function capabilityUrlFromAddress(carrierId: string, trackingNumber: string, address: LinkAddress): string | null {
  return capabilityUrlTakesAddress(carrierId, trackingNumber)
    ? transOFlexAddressUrl(trackingNumber, address.postcode, address.houseNumber) : null;
}

/** The delivery address in a kept link that carries one (`capabilityUrlFromAddress`), to be shown and changed again; null for any other link. */
export function capabilityUrlAddress(carrierId: string, trackingNumber: string, url: string): LinkAddress | null {
  if (!capabilityUrlTakesAddress(carrierId, trackingNumber)) return null;
  try {
    const { postcode, houseNumber } = readTransOFlexTrackingUrl(url, trackingNumber);
    return { postcode: postcode ?? '', houseNumber: houseNumber ?? '' };
  } catch {
    return null;
  }
}

/**
 * A required input the parcel lacks. It stays a TypeError for callers of `normalizeCarrierInputs`;
 * the tracker reports it as the `InputRequiredError` it is.
 */
export class MissingCarrierInputError extends TypeError {
  constructor(readonly field: CarrierInputField, readonly carrier: string, message: string) {
    super(message);
  }
}

function missingInputMessage(carrierId: string, field: CarrierInputField, requirement: CarrierRequirementRule): string {
  const name = carrierDefinition(carrierId).displayName;
  if (field === 'trackingUrl') return `${name} requires its complete tracking URL`;
  if (field === 'phoneDigits') return `${name} requires the last four digits of a phone number`;
  if (field === 'houseNumber') return `${name} requires the house number of the delivery address`;
  if (requirement.validator === 'swissPostcode') return `${name} requires the four-digit delivery postcode`;
  if (requirement.validator === 'francePostcode' || requirement.validator === 'germanyPostcode') {
    return `${name} requires the five-digit delivery postcode`;
  }
  if (requirement.validator === 'swissOrFrancePostcode') return `${name} requires a four- or five-digit delivery postcode`;
  if (requirement.validator === 'paackPostcode') return 'Paack requires the delivery postcode';
  return `${name} requires the delivery postcode`;
}

/**
 * What a form collected for a carrier and a number, checked and normalized. A lookup (`forLookup`) runs without an input
 * the form asks for though the carrier answers without it (`showsMore`).
 */
export function normalizeCarrierInputs(
  carrierId: string,
  trackingNumber: string,
  trackingUrl: string,
  postcode: string,
  phoneDigits = '',
  houseNumber = '',
  forLookup = false,
): Record<CarrierInputField, string | null> {
  const supplied: Record<CarrierInputField, string | null> = {
    trackingUrl: trackingUrl.trim() || null,
    postcode: postcode.trim() || null,
    phoneDigits: phoneDigits.trim() || null,
    houseNumber: houseNumber.trim() || null,
  };
  const mondialBarcode = carrierId === 'mondial-relay' && /^\d{26}$/.test(trackingNumber);
  if (mondialBarcode && !isValidMondialRelayBarcode(trackingNumber)) {
    throw new TypeError('Invalid Mondial Relay barcode');
  }
  const requirements = new Map<CarrierInputField, CarrierRequirementRule>(
    activeRequirements(carrierId, trackingNumber).map((item) => [item.field, item]),
  );
  if (mondialWithoutPostcode(carrierId, trackingNumber) && supplied.postcode) {
    requirements.set('postcode', { field: 'postcode', validator: 'internationalPostcode' });
  }
  const pickup = pickupRequirement(carrierId, trackingNumber);
  if (pickup && supplied[pickup.field] && !requirements.has(pickup.field)) requirements.set(pickup.field, pickup);
  const standsIn = supplied.trackingUrl !== null && !requirements.has('trackingUrl') && isStandInSite(carrierId, supplied.trackingUrl);
  if (standsIn) supplied.trackingUrl = carrierCapabilityUrl(carrierId, trackingNumber, supplied.trackingUrl!);
  for (const [field, value] of Object.entries(supplied) as Array<[CarrierInputField, string | null]>) {
    if (value !== null && !requirements.has(field)) {
      if (field === 'trackingUrl') {
        if (standsIn) continue;
        throw new TypeError('A tracking URL is not used for this carrier or tracking number');
      }
      if (field === 'phoneDigits') {
        throw new TypeError('Phone digits are not used for this carrier or tracking number');
      }
      if (field === 'houseNumber') {
        throw new TypeError('A house number is not used for this carrier or tracking number');
      }
      throw new TypeError('A delivery postcode is not used for this carrier or tracking number');
    }
  }
  for (const [field, requirement] of requirements) {
    const value = supplied[field];
    if (!value) {
      // An optional input only unlocks extra detail; a supplied one is still checked below.
      if (requirement.optional || (forLookup && requirement.showsMore) || (requirement.replacedByUrl && standsIn && supplied.trackingUrl)) continue;
      throw new MissingCarrierInputError(field, carrierId, missingInputMessage(carrierId, field, requirement));
    }
    switch (requirement.validator) {
      case 'planzerSharedUrl':
      case 'planzerDeliveryUrl':
      case 'dachserCapabilityUrl':
      case 'instaboxCapabilityUrl':
      case 'budbeeCapabilityUrl':
      case 'truskCapabilityUrl':
      case 'sevenHoursCapabilityUrl':
      case 'pickupMtaaniCapabilityUrl':
      case 'steadfastCapabilityUrl':
      case 'freightwaysCapabilityUrl':
      case 'amazonShareUrl':
      case 'temuShareUrl':
      case 'mendrixCapabilityUrl':
      case 'transOFlexCapabilityUrl':
      case 'trackYourParcelUrl':
        supplied[field] = capabilityUrl(requirement.validator, value, trackingNumber, carrierId)!;
        break;
      case 'swissPostcode':
        if (!/^\d{4}$/.test(value)) {
          throw new TypeError(
            `${carrierDefinition(carrierId).displayName} requires the four-digit delivery postcode`,
          );
        }
        break;
      case 'francePostcode':
      case 'germanyPostcode':
        if (!/^\d{5}$/.test(value)) {
          throw new TypeError(
            `${carrierDefinition(carrierId).displayName} requires the five-digit delivery postcode`,
          );
        }
        break;
      case 'swissOrFrancePostcode':
        if (!/^\d{4,5}$/.test(value)) {
          throw new TypeError(
            `${carrierDefinition(carrierId).displayName} requires a four- or five-digit delivery postcode`,
          );
        }
        break;
      case 'internationalPostcode':
        // The carrier delivers abroad too: any country's postcode, checked by the carrier itself.
        if (!DELIVERY_POSTCODE.test(deliveryPostcodeText(value))) {
          throw new TypeError(`${carrierDefinition(carrierId).displayName} requires a valid delivery postcode`);
        }
        supplied[field] = deliveryPostcodeText(value);
        break;
      case 'paackPostcode': {
        const rawPostcode = value.toLocaleUpperCase('en-US');
        if (!/^(?=.{3,10}$)(?=.*\d)[A-Z0-9]+(?:[ -][A-Z0-9]+)*$/.test(rawPostcode)) {
          throw new TypeError('Paack requires a valid delivery postcode');
        }
        supplied[field] = rawPostcode.replace(/\s+/g, '');
        break;
      }
      case 'colisPrivePostcode': {
        const normalized = colisPrivePostcode(value);
        if (!normalized) {
          throw new TypeError(`${carrierDefinition(carrierId).displayName} requires a French, Belgian or Luxembourg delivery postcode`);
        }
        supplied[field] = normalized;
        break;
      }
      case 'phoneLastFour':
        // The digits are a credential: the message never repeats them.
        if (!/^\d{4}$/.test(value)) {
          throw new TypeError(`${carrierDefinition(carrierId).displayName} takes the last four digits of a phone number`);
        }
        break;
      case 'houseNumber': {
        // Private like the phone digits: the message never repeats it.
        const normalized = houseNumberText(value);
        if (!normalized) {
          throw new TypeError(`${carrierDefinition(carrierId).displayName} takes a house number such as 12, 12a or 12-14`);
        }
        supplied[field] = normalized;
        break;
      }
      default:
        requirement.validator satisfies never;
    }
  }
  return supplied;
}

/** A recipient postcode for universal providers; independent of a carrier's own credentials. */
export function normalizeDeliveryPostcode(value: string): string {
  const normalized = deliveryPostcodeText(value);
  if (!DELIVERY_POSTCODE.test(normalized)) {
    throw new TypeError('A valid delivery postcode is required');
  }
  return normalized;
}
