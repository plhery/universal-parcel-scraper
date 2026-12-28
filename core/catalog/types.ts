/**
 * Catalog vocabulary.
 *
 * What it is: the shape of a merged `carrier.json` entry and the typed views
 * the application consumes (carrier info, capabilities, input requirements,
 * tracking links).
 * What it is not: no data, no behaviour and no provider I/O; every declaration
 * here is erased at build time.
 */
import type { CarrierId } from '../../generated/catalog.js';
import type { DetectionConfidence } from '../detection/types.js';

export type CarrierTrackingMode = 'automatic' | 'link-only';
export type CarrierInputField = 'trackingUrl' | 'postcode' | 'phoneDigits' | 'houseNumber';
export type CarrierInputValidator =
  | 'planzerSharedUrl'
  | 'planzerDeliveryUrl'
  | 'dachserCapabilityUrl'
  | 'instaboxCapabilityUrl'
  | 'budbeeCapabilityUrl'
  | 'truskCapabilityUrl'
  | 'sevenHoursCapabilityUrl'
  | 'pickupMtaaniCapabilityUrl'
  | 'steadfastCapabilityUrl'
  | 'freightwaysCapabilityUrl'
  | 'amazonShareUrl'
  | 'temuShareUrl'
  | 'mendrixCapabilityUrl'
  | 'transOFlexCapabilityUrl'
  | 'trackYourParcelUrl'
  | 'swissPostcode'
  | 'francePostcode'
  | 'germanyPostcode'
  | 'swissOrFrancePostcode'
  | 'internationalPostcode'
  | 'paackPostcode'
  | 'colisPrivePostcode'
  | 'phoneLastFour'
  | 'houseNumber';

/** A carrier's own link that stands for an input its lookup otherwise needs. */
export type CarrierUrlStandIn = 'mondialRelayShopUrl';

/** What the "add a parcel" forms render for a carrier that needs extra input. */
export interface CarrierInputRequirement {
  field: CarrierInputField;
  whenTrackingNumber?: string;
  /** The form may be submitted without it; a supplied value is still checked. */
  optional?: boolean;
  /**
   * The carrier answers without this input and shows more of the parcel with it, whatever else answers: a
   * parcel saved without it is worth asking for it. Beside an input that is not optional, the form asks for
   * it all the same, and only a lookup made without the form runs without it (GLS Germany's postcode, whose
   * parcels show their status alone). Unset where the carrier needs it for only some parcels of the shape
   * and asks for those.
   */
  showsMore?: boolean;
  /**
   * The lookup reads the country the postcode is from (`postcodeCountry`), so it is worth naming
   * beside the postcode. Unset where the carrier reads the postcode alone.
   */
  readsCountry?: boolean;
  /**
   * The carrier's own link can find the parcel without this input, as Mondial Relay's does with the shop's brand:
   * a form that was given such a link leaves the input out (`carrierRequirements` with the link).
   */
  replacedByUrl?: CarrierUrlStandIn;
  label: string;
  type: 'text' | 'url';
  placeholder?: string;
  help?: string;
  pattern?: string;
  maxLength?: number;
  inputMode?: 'numeric' | 'text' | 'url';
  autoComplete?: string;
}

/** What the server checks that extra input against. */
export interface CarrierRequirementRule {
  field: CarrierInputField;
  validator: CarrierInputValidator;
  whenTrackingNumber?: string;
  optional?: boolean;
  /** The carrier answers without the input and shows more with it (`CarrierInputRequirement.showsMore`). */
  showsMore?: boolean;
  /** The carrier's own link that finds the parcel without the input (`CarrierInputRequirement.replacedByUrl`). */
  replacedByUrl?: CarrierUrlStandIn;
}

export interface CarrierCatalogRequirement
  extends CarrierInputRequirement, CarrierRequirementRule {}

export interface CarrierCapabilities {
  tracking: {
    mode: CarrierTrackingMode;
    adapter: string | null;
    requirements: CarrierInputRequirement[];
  };
  selectable: boolean;
  timezone: string;
}

export interface CarrierInfo {
  id: CarrierId;
  name: string;
  /** Other names the carrier is known by, searched by the carrier pickers. */
  aliases: readonly string[];
  /** ISO codes of the countries it delivers in under its own name, home first. */
  countries: readonly string[];
  trackingSiteName?: string;
  /** Accent used for the carrier chip in the UI. */
  color: string;
  /** The carrier's page for the number; with a delivery postcode, the page that has it filled in, where the carrier has one. */
  trackingUrl?: (trackingNumber: string, postcode?: string) => string;
  /** The carrier's public page for typing a tracking number in, linked when the number is hidden. */
  trackingSearchUrl?: string;
  /** The carrier's official help and contact page for someone receiving a parcel, linked when it stops moving. */
  helpUrl?: string;
  /** Whether the carrier's tracking leaves out the number's journey in the destination country. */
  hidesDestinationLeg?: (trackingNumber: string) => boolean;
  /** Set when the carrier has no live official page, and why; it is tracked through the universal providers, or by its adapter when the service behind the page still answers. */
  noOfficialPage?: CarrierNoOfficialPage;
  capabilities: CarrierCapabilities;
}

export interface DetectionRule {
  pattern: string;
  /** Additional condition on the input before separators are removed. */
  rawPattern?: string;
  confidence: Exclude<DetectionConfidence, 'none'>;
  checksum?:
    | 's10' | 'mondial-relay' | 'hermes' | 'gls' | 'dhl-express' | 'tnt' | 'poczta-polska' | 'correos-spain' | 'dpd' | 'usps' | 'sscc'
    | 'ups' | 'colissimo' | 'ukrposhta' | 'evri' | 'mod7' | 'gs1' | 'ontrac' | 'luhn' | 'fedex' | 'sf-express'
    | 'fedex-ground-96' | 'fedex-1d' | 'identcode' | 'fedex-ground-economy' | 'pos-laju' | 'saia' | 'magyar-posta' | 'poste-italiane'
    | 'frankier-id' | 'dhl-ecommerce-pl' | 'mondial-relay-head' | 'gs1-digits' | 'luhn-digits' | 's10-serial' | 'gofo-europe'
    | 'j-and-t-de' | 'j-and-t-de-digits' | 'cainiao-hd' | 'australia-post' | 'poczta-polska-px' | 'chronopost' | 'air-waybill' | 'rl-carriers';
  /** Low confidence only: number evidence that lists this carrier first among suggestions. */
  preferred?: boolean;
  /** Low confidence only: a shape prose shares, offered for a number given on its own, never one read out of a text. */
  standalone?: boolean;
  /**
   * Low confidence only: a shape printed elsewhere too, such as a shop's own number. When the country hint names a
   * country the carrier does not serve, recognition asks it about a number only such rules offer only once the other
   * candidates have all missed it (`outsideCountry`).
   */
  servedCountriesOnly?: boolean;
  /**
   * Low confidence only: a shape the carrier is asked about only for a lookup from one of its countries. Recognition
   * leaves the carrier out for a number only such rules offer when the country hint names another country, or there is
   * none, unless a provider names the carrier; detection still suggests it.
   */
  servedCountryLookupsOnly?: boolean;
  /**
   * Low confidence only: a shape too weak to ask the carrier about beside the others, such as a range another
   * carrier's numbers fill. Recognition asks the carrier about a number only such rules offer only once every other
   * candidate has missed it (`lastResort`).
   */
  lastResort?: boolean;
  /**
   * Low confidence only, with no other flag: a short or shapeless code that many other numbers share, valid only where
   * a text names the carrier beside it ("Airmee tracking number: 604KD2"). Such a rule is no rule detection reads: the
   * catalog keeps it in the carrier's `namedOnlyRules`, and only a text's label or line that names the carrier reads it.
   */
  namedOnly?: boolean;
}

/** A link rule as it is written in the catalog, before its regexes compile. */
export interface RawTrackingLinkRule {
  domains: readonly string[];
  params?: readonly string[];
  /** Capture a number from the whole query, for portals without named parameters. */
  query?: string;
  /** Capture a number from the path; a path it does not capture from yields none. */
  path?: string;
  /** Limit the rule to the paths it matches, for pasted and partner links alike. */
  pathPattern?: string;
  fragment?: string;
  detectFromNumber?: boolean;
  /**
   * Name the carrier only for a number its own detection rules offer. Any other
   * number the link holds is detected on its own.
   */
  ownNumbersOnly?: boolean;
  keepsCapabilityUrl?: boolean;
  /**
   * Query parameters whose value finds the parcel beside its number, as the shop's brand does on Mondial Relay's
   * links: a link that holds one of them is kept with the parcel, and any other link is not.
   */
  capabilityParams?: readonly string[];
  /**
   * The link vouches for an id of six to forty letters alone, as 7 Hours Express's names an order:
   * a number otherwise reads only with a digit or a carrier's rule claiming it.
   */
  lettersOnlyIds?: boolean;
  /** Query parameters that hold the delivery postcode beside the number, as the carrier's own page writes them. */
  postcodeParams?: readonly string[];
  /** Capture the delivery postcode from the path. */
  postcodePath?: string;
}

/**
 * How a carrier's page takes the numbers of one layout that `trackingUrlTemplate` does not open as they are kept, in
 * capitals without separators. It is plain data, so a client in any language builds the link `trackingUrl` gives; only
 * Amazon's and Yanwen's links, and Colis Privé's with a postcode, are built in code.
 */
export interface TrackingUrlForm {
  /** Regular expression for the whole normalized number. */
  pattern: string;
  /** The number as the page takes it, with the pattern's groups at `$1` to `$9`. Absent: as it is kept. */
  number?: string;
  /** The page takes the number in lower case only. */
  lowercase?: true;
  /** The page that knows these numbers, in place of both templates. Without `{trackingNumber}` it opens on its form. */
  url?: string;
}

/** Why a carrier has no live official page: its site no longer answers, or no site of its own is known. */
export type CarrierNoOfficialPage = 'down' | 'unknown';

/** A carrier's pages for someone receiving a parcel, read with `carrierPages` from `universal-parcel-scraper/pages`. */
export interface CarrierPages {
  /** The carrier's public page for typing a tracking number in. */
  trackingSearchUrl?: string;
  /** The carrier's official help and contact page for someone receiving a parcel. */
  helpUrl?: string;
}

/**
 * One merged catalog entry: everything the app knows about a carrier. A browser bundle's table, which `#catalog` serves
 * under the `browser` condition, has no `canaryUrl`, `trackingSearchUrl` or `helpUrl`.
 */
export interface CarrierDefinition {
  displayName: string;
  displayNames?: Record<string, string>;
  aliases?: readonly string[];
  countries?: readonly string[];
  trackingSiteName?: string;
  color: string;
  selectable: boolean;
  timezone: string;
  canaryUrl?: string;
  /**
   * Set when the carrier has no live official page and is tracked through the universal providers, or by its adapter
   * when the service behind the page still answers: `down` when the site it was known by no longer answers, `unknown`
   * when no site of its own is known. It has no canary URL and no tracking, search or help page.
   */
  noOfficialPage?: CarrierNoOfficialPage;
  tracking: {
    mode: CarrierTrackingMode;
    adapter: string | null;
    upstreamName?: string;
    requirements?: readonly CarrierCatalogRequirement[];
    /**
     * An input the carrier names the place where a parcel waits with, and shows nothing more with before the parcel is
     * there: a form asks for it once the parcel waits and no place is known, not when it is added (`pickupRequirement`).
     */
    pickupInput?: CarrierCatalogRequirement;
    /** Present when the adapter can recognize a number; higher is asked first. */
    recognitionRank?: number;
    /** The normalized numbers recognition can answer; others the carrier's rules offer are not asked. */
    recognitionPattern?: string;
    /**
     * Recognition asks the carrier about a bare run of digits with the others only when the caller's country hint is
     * one of its countries; otherwise, or without a hint, only once they have all missed it (`outsideCountry`).
     */
    recognitionServedCountriesOnly?: boolean;
    /** Opt-in browser confirmation; higher is asked first after HTTP is inconclusive. */
    browserRecognitionRank?: number;
    /** The normalized numbers browser recognition asks about; others the carrier's rules offer are not asked. */
    browserRecognitionPattern?: string;
    /** The least minutes between two lookups of one number, after a failed one, and while the parcel is out for delivery. */
    refresh?: { minMinutes: number; afterFailureMinutes?: number; outForDeliveryMinutes?: number };
    localClocks?: boolean;
    /** The carrier's page states every scan on one clock of its own, not the clock where the scan happened. */
    pageClock?: boolean;
    /** Every scan the adapter dates by its day alone is one the carrier gives no clock by design. */
    dateOnlyScans?: boolean;
    /** The number is the token of the link that opens the parcel, not one the carrier prints. */
    linkToken?: boolean;
    /** A lookup can open a browser: the private browser service or a local or remote Chromium. */
    browser?: boolean;
  };
  trackingUrlTemplate?: string;
  /** `trackingUrlTemplate` with the delivery postcode filled in as well, at `{postcode}`. */
  postcodeTrackingUrlTemplate?: string;
  /** Which numbers a page takes in another form, or another page opens; the first form that fits is used. */
  trackingUrlForms?: readonly TrackingUrlForm[];
  trackingSearchUrl?: string;
  helpUrl?: string;
  /**
   * The parts of the carrier's links that name the page's language, by language, for a site that has it in several.
   * `localizedCarrierUrl` puts the reader's in place of the one written; a language an entry lacks takes its English.
   */
  pageLanguages?: readonly Readonly<Record<string, string>>[];
  /** Regular expression matched against the normalized number. */
  hidesDestinationLeg?: string;
  linkRules: readonly RawTrackingLinkRule[];
  detectionRules: readonly DetectionRule[];
  /** Shapes valid only where a text names the carrier beside the code (`namedOnly`); detection never reads them. */
  namedOnlyRules?: readonly DetectionRule[];
}
