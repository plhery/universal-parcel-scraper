/**
 * What the platforms that run a page on a Shopify shop's own address (`<shop>/apps/<platform>`) share: the path under
 * the language a shop selling abroad puts first (`<shop>/en-us/apps/<platform>`), the shop's name, and its myshopify
 * domain, by which such a platform knows the shop.
 */
import { HostCache, requestHeaders, statusFailure, textMatch } from './request.js';
import type { ShopLinkFailure, ShopLinkResolveOptions } from './types.js';

const SHOP_DOMAIN = /Shopify\.shop\s*=\s*(["'])([a-z\d][a-z\d-]{0,62}\.myshopify\.com)\1/i;
/** A shop's page is a few hundred kilobytes, and names its domain in its head. */
const MOST_PAGE = 3 * 1024 * 1024;

const DOMAINS = new HostCache();

/** The path of an app's page on a shop, under a language or not. */
export function appPath(app: string): RegExp {
  return new RegExp(`^(?:/[a-z]{2,3}(?:-[a-z\\d]{2,4})?)?/apps/${app}/?$`, 'i');
}

/** The shop an address names: its domain, or its name on myshopify.com. */
export function storeName(url: URL): string {
  return url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.myshopify\.com$/, '');
}

/** The shop's myshopify domain: its host when that is one, else the one its page names as `Shopify.shop`, read once per host. */
export async function storeDomain(url: URL, fetcher: typeof fetch, signal: () => AbortSignal, options: ShopLinkResolveOptions): Promise<{ domain: string } | { reason: ShopLinkFailure }> {
  const host = url.hostname.toLowerCase();
  if (host.endsWith('.myshopify.com')) return { domain: host };
  const cached = DOMAINS.get(host);
  if (cached) return { domain: cached };
  const response = await fetcher(`${url.origin}${url.pathname}`, {
    headers: requestHeaders(options, 'text/html'), signal: signal(), credentials: 'omit', referrerPolicy: 'no-referrer',
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { reason: statusFailure(response.status) };
  }
  const domain = (await textMatch(response, SHOP_DOMAIN, MOST_PAGE))?.[2]?.toLowerCase();
  if (!domain) return { reason: 'unsupported' };
  DOMAINS.set(host, domain);
  return { domain };
}
