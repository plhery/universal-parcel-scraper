/**
 * Carriers' short links: those that write their parcel's code into themselves, read with no request, and those whose
 * redirect names the parcel, as a shop's own delivery link does.
 *
 * Airmee's delivery emails link `airm.ee/<eight characters>`, whose page opens
 * `tracking.airmee.com/#/track/<the same eight>`. The tracker's own script reads the first four characters as a number
 * in URL-safe base64, the parcel's code in hexadecimal, padded to six, and the last four as a hash of the recipient's
 * phone number, which shows the delivery without asking for the phone. The code is kept only when it has the shape of
 * Airmee's codes, six capitals and digits with at least one digit (the catalog's `airmee-named`); the hash is dropped.
 * A link that is not eight such characters, or whose code has no digit, gives nothing.
 */

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const AIRMEE_SHORT_PATH = /^\/([A-Za-z0-9_-]{4})[A-Za-z0-9_-]{4}\/?$/;
const AIRMEE_CODE = /^(?=[A-F]*\d)[0-9A-F]{6}$/;

/**
 * A carrier's short link that writes nothing into itself and redirects to the parcel's page: Budbee's messages link
 * `bdb.ee/<code>`, which Budbee documents as its tracking link, and shops' emails `budbee.com/s/<code>`, so either is
 * one whatever its words. Zara's emails link each delivery as `www.zara.com/integration/<digit>/tracking/<token>`,
 * which redirects to the carrier's page with the number.
 */
export function redirectingShortLink(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return (host === 'bdb.ee' && /^\/[A-Za-z0-9_-]{4,40}\/?$/.test(url.pathname))
    || (host === 'budbee.com' && /^\/s\/[A-Za-z0-9_-]{4,40}\/?$/.test(url.pathname))
    || (host === 'www.zara.com' && /^\/integration\/\d+\/tracking\/[A-Za-z0-9_-]{20,200}\/?$/.test(url.pathname));
}

/** The number four URL-safe base64 characters write. */
function base64Number(characters: string): number {
  let value = 0;
  for (const character of characters) value = value * 64 + BASE64URL.indexOf(character);
  return value;
}

/** The parcel page a carrier's short link opens, without what the link holds beyond the parcel's code. */
export function shortLinkDestination(url: URL): URL | undefined {
  if (url.hostname.toLowerCase() !== 'airm.ee') return undefined;
  const half = AIRMEE_SHORT_PATH.exec(url.pathname)?.[1];
  if (!half) return undefined;
  const code = base64Number(half).toString(16).toUpperCase().padStart(6, '0');
  return AIRMEE_CODE.test(code) ? new URL(`https://tracking.airmee.com/#/track/${code}`) : undefined;
}
