/**
 * Shop tracking-page links.
 *
 * What it is: recognizes the links shops put in shipping emails to their own tracking page, run by a platform such as
 * parcelLab, Narvar, AfterShip, Sendcloud, ParcelPanel, Manhattan Active Omni, Shipup, Karla, Track123, ShipStation or
 * Seven Senders, Shopify's order pages, Amazon's short links to a Share tracking page, Budbee's short links, Zara's delivery links, bpost's mailed links, and a mailing tool's
 * click redirect worded like tracking or like viewing the order, and resolves one to the carrier and tracking number
 * of each parcel it names.
 * What it is not: no tracking. Recognition reads only the string. A link that carries its numbers resolves with no
 * request; parcelLab's order links take up to four bounded, anonymous, read-only requests to the platform (the shop's
 * page, two of the page's own scripts at most, then the order), Shopify's order pages the redirects that open the
 * order and two requests to the customer account API, Shipup's links their redirect to the shop's page, the page and
 * the order, Karla's, Track123's and ParcelPanel's order links the shop's page and the order (the page once per shop),
 * a Seven Senders link the order alone,
 * an Amazon short link one, whose redirect is read, a click redirect a few to the mailing tool, a Budbee short link
 * the same to Budbee and a Zara delivery link to Zara, and a link bpost mails one to bpost's tracker, through the caller's fetch. Of the order, only its parcels, its number, when it was placed and where the shop says it and each
 * parcel stand (`order`, `stage`) are read, before the shop ships as after; no address, name or item is kept. The
 * shop's stage is its own word and clock, kept apart from the carrier's tracking.
 * Browser-safe: plain fetch, no Node APIs. A browser's fetch hides where a redirect leads and keeps no cookie of its
 * own answers, so click redirects, Amazon's, Budbee's and Shipup's short links, Zara's delivery links and Shopify's order pages stay unresolved there.
 */
import { amazonShortLink, resolveAmazonShortLink } from './amazon.js';
import { bpostMailedLink, resolveBpostMailedLink } from './bpost.js';
import { karlaLink, resolveKarlaLink } from './karla.js';
import { carrierLinkParcel } from './parcel.js';
import { parcelLabLink, resolveParcelLabLink } from './parcellab.js';
import { parcelPanelLink, resolveParcelPanelLink } from './parcelpanel.js';
import { platformLink, resolvePlatformLink } from './platforms.js';
import { carriedDestination, carrierShortLink, followRedirectLink, redirectLink } from './redirects.js';
import { resolveSevenSendersLink, sevenSendersLink } from './sevensenders.js';
import { resolveShipupLink, shipupLink } from './shipup.js';
import { resolveShopifyLink, shopifyLink } from './shopify.js';
import { resolveTrack123Link, track123Link } from './track123.js';
import type { ShopLinkResolution, ShopLinkResolveOptions, ShopTrackingLink } from './types.js';

export type {
  ShopLinkFailure, ShopLinkParcel, ShopLinkResolution, ShopLinkResolveOptions, ShopOrder, ShopOrderStage, ShopTrackingLink,
  ShopTrackingPlatform,
} from './types.js';

/** The most links one text is read for: an email prints a few dozen. */
const MOST_LINKS = 200;

/** The levels of addresses a link is read through: a mailing tool's link may carry another's, which carries the page. */
const MOST_CARRIED_LEVELS = 2;

/** A web address as an email writes it, without the punctuation that ends its sentence. */
function webAddress(raw: string): URL | undefined {
  try {
    const url = new URL(raw.trim().replace(/[>'")\],;.!?]+$/, ''));
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The address a link writes into itself, read with no request and whatever its words: Amazon SES' `awstrack.me` and `/CL0/`,
 * a `/lnk/` link's base64, as DHL eCommerce's notifications write it, parcelLab's click counter's, and the parcel page
 * of Airmee's `airm.ee` short links, up to two levels in, as an SES link that carries a `/lnk/` link. It is the address
 * the link opens, to be read in its place like any link the email holds; a link that writes no address into itself
 * gives none, and neither does a short link whose code is not a parcel's.
 */
export function carriedLink(raw: string): string | undefined {
  let carried = webAddress(raw);
  for (let level = 0; carried && level < MOST_CARRIED_LEVELS; level++) {
    const next = carriedDestination(carried);
    if (!next) return level ? carried.href : undefined;
    carried = next;
  }
  return carried?.href;
}

/** The shop platform's page an address is, or a short link that opens a parcel: Amazon's, to its Share tracking page, or a carrier's own. */
function platformPage(url: URL): ShopTrackingLink | undefined {
  return parcelLabLink(url) ?? shopifyLink(url) ?? platformLink(url) ?? shipupLink(url) ?? karlaLink(url) ?? track123Link(url)
    ?? parcelPanelLink(url) ?? sevenSendersLink(url) ?? amazonShortLink(url) ?? carrierShortLink(url) ?? bpostMailedLink(url);
}

/**
 * The shop tracking-page link a URL is, if it is one. A link that writes a shop platform's page into itself, as
 * parcelLab's click counter does, is that page's link. With the link's `words`, its text or the words written just
 * before it, a mailing tool's click redirect is one too when they read like tracking ("Track your parcel",
 * "Sendung verfolgen") or like viewing the order ("View your order", "Bestellung ansehen") and nothing reads like
 * unsubscribing.
 */
export function shopTrackingLink(raw: string, words?: string): ShopTrackingLink | undefined {
  const url = webAddress(raw);
  if (!url) return undefined;
  const carried = carriedDestination(url);
  const shop = platformPage(carried ?? url);
  return shop ?? (words === undefined ? undefined : redirectLink(url, words));
}

/**
 * The shop tracking-page links a text holds, each once, in the order written: links in prose and in an HTML
 * email's `href`s alike, with HTML's `&amp;` read as `&`.
 */
export function shopTrackingLinks(text: string): ShopTrackingLink[] {
  const found = new Map<string, ShopTrackingLink>();
  for (const raw of (text.match(/https?:\/\/[^\s<>"']+/gi) ?? []).slice(0, MOST_LINKS)) {
    const link = shopTrackingLink(raw.replace(/&amp;/gi, '&'));
    if (link && !found.has(link.url)) found.set(link.url, link);
  }
  return [...found.values()];
}

/**
 * The parcels a shop tracking-page link names, or why it named none. A click redirect is followed to its destination,
 * which is never loaded: a carrier's link names its parcel, a shop platform's link is resolved as one, and any other
 * page stays unsupported. A platform's page that names no parcel yet comes back as the resolution's `link`, to be
 * resolved again later in the redirect's place; a Shipup link that redirected to the shop's page gives that page.
 */
export async function resolveShopTrackingLink(link: ShopTrackingLink | string, options: ShopLinkResolveOptions = {}): Promise<ShopLinkResolution> {
  const known = typeof link === 'string' ? shopTrackingLink(link) : link;
  if (!known) return { status: 'unresolved', reason: 'unsupported' };
  if (known.platform === 'parcellab') return resolveParcelLabLink(known, options);
  if (known.platform === 'shopify') return resolveShopifyLink(known, options);
  if (known.platform === 'amazon') return resolveAmazonShortLink(known, options);
  if (known.platform === 'shipup') return resolveShipupLink(known, options);
  if (known.platform === 'karla') return resolveKarlaLink(known, options);
  if (known.platform === 'track123') return resolveTrack123Link(known, options);
  if (known.platform === 'parcelpanel') return resolveParcelPanelLink(known, options);
  if (known.platform === 'sevensenders') return resolveSevenSendersLink(known, options);
  if (known.platform !== 'redirect') return resolvePlatformLink(known);
  const mailed = await resolveBpostMailedLink(known, options);
  if (mailed) return mailed;
  const started = Date.now();
  const followed = await followRedirectLink(known, options);
  if ('reason' in followed) return { platform: 'redirect', status: 'unresolved', reason: followed.reason };
  const parcel = carrierLinkParcel(followed.destination);
  if (parcel) return { platform: 'redirect', status: 'resolved', parcels: [parcel] };
  const shop = platformPage(followed.destination);
  if (!shop) return { platform: 'redirect', status: 'unresolved', reason: 'unsupported' };
  const timeoutMs = Math.max(1, (options.timeoutMs ?? 10_000) - (Date.now() - started));
  const resolved = await resolveShopTrackingLink(shop, { ...options, timeoutMs });
  return resolved.status === 'unresolved' && resolved.reason !== 'unsupported' ? { ...resolved, link: resolved.link ?? shop } : resolved;
}
