/**
 * How adapters name themselves to carriers that accept a plain client. Hosts
 * set their own through the `userAgent` option, so one blocked install does
 * not block the rest. Adapters of sites that refuse other clients send `CHROME_USER_AGENT`.
 */
export const DEFAULT_USER_AGENT = 'Mozilla/5.0 (compatible; PeekDeliveryTracker/1.0)';

/**
 * The latest Chrome's User-Agent, for sites whose firewall answers other clients with an HTTP 403
 * or a page of its own. Chrome writes its version with zeros after the major one.
 */
export const CHROME_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Safari/537.36';

/** The host's User-Agent when it is a usable header value, else the default. */
export function userAgentOf(configured: string | null | undefined): string {
  if (configured === undefined || configured === null) return DEFAULT_USER_AGENT;
  const value = configured.trim();
  if (!value || value.length > 256 || /[^\x20-\x7e]/.test(value)) throw new TypeError('User-Agent must be 1 to 256 printable ASCII characters');
  return value;
}
