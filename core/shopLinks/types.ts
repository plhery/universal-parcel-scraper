import type { CarrierResult } from '../result/index.js';
import type { CarrierId } from '../../generated/catalog.js';
import type { DetectionConfidence } from '../detection/types.js';

/**
 * The shop tracking-page platforms whose links name a parcel, Shopify's order pages among them, `redirect`, a
 * mailing tool's click redirect to a carrier's or such a platform's page, and `amazon`, Amazon's short link to a
 * parcel's Share tracking page.
 */
export type ShopTrackingPlatform =
  | 'parcellab' | 'narvar' | 'aftership' | 'sendcloud' | 'parcelpanel' | 'manhattan' | 'shopify' | 'redirect' | 'amazon'
  | 'shipup' | 'karla' | 'track123';

/** A link to a shop's tracking page, which names a parcel without being a carrier's link. */
export interface ShopTrackingLink {
  platform: ShopTrackingPlatform;
  url: string;
  /** The shop the page is for, as its address names it (`hm` for `hm.delivery-status.com`, a ParcelPanel shop's domain). */
  shop?: string;
}

/** A parcel a shop's tracking page names. */
export interface ShopLinkParcel {
  trackingNumber: string;
  carrier: CarrierId;
  confidence: DetectionConfidence;
  /** The platform's own code for the courier, as the shop gave it. */
  courierCode?: string;
  /**
   * The link the carrier tracks the parcel by, where the number alone is not enough: an Amazon Share tracking link,
   * whose share token is the number. It is kept with the parcel, as the paste parser's `trackingUrl` is.
   */
  trackingUrl?: string;
}

/**
 * Why a link named no parcel: the platform holds no such order or no longer shows it (`not_found`), the order has
 * no tracking number yet, as before dispatch (`no_tracking_yet`), the platform refused the request or limited its
 * rate, did not answer readably (`unavailable`), or the link is of a form no resolver reads (`unsupported`).
 */
export type ShopLinkFailure = 'not_found' | 'no_tracking_yet' | 'refused' | 'rate_limited' | 'unavailable' | 'unsupported';

/**
 * A resolution's `session` is what the next resolution of the same link takes back as `options.session`, so that it
 * asks as the same browser: Shopify's order pages give a link's order to five browsers at most. `link` is the platform
 * page a click redirect, or Shipup's notification link, led to, to be resolved again in its place: the redirect counts
 * a click each time.
 */
export type ShopLinkResolution =
  | { platform: ShopTrackingPlatform; shop?: string; status: 'resolved'; parcels: ShopLinkParcel[]; session?: string }
  /** `platform` is absent for a link no platform's resolver recognizes. */
  | { platform?: ShopTrackingPlatform; shop?: string; status: 'unresolved'; reason: ShopLinkFailure; session?: string; link?: ShopTrackingLink };

export interface ShopLinkResolveOptions {
  /** Opt-in private consumer. Called only for uniquely identified outbound signed orders. */
  onParcelLab?: (parcel: ShopLinkParcel, access: ParcelLabAccess, result: CarrierResult | null) => void | Promise<void>;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
  /** The whole resolution's time, all requests included. Defaults to ten seconds. */
  timeoutMs?: number;
  userAgent?: string;
  /** The `session` an earlier resolution of the same link gave, kept as it came. */
  session?: string;
}

/** Private order access. Never expose in a resolution, URL shown to users, telemetry or shared cache. */
export interface ParcelLabAccess {
  user: string;
  orderNo: string;
  signature: string;
  shipment: string;
  number: string;
  carrier: string;
}
