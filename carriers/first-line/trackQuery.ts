/**
 * The tracker software FIRST LINE's, OCK's and CNTOIN's sites run. A page opens an anonymous PHP session and holds, in
 * its script, the lookup's address signed for that session (`query.php?meter=track_query&…&sign=…`). The script posts
 * the number there with the session's cookies and the page as referrer. FIRST LINE's and OCK's reply is
 * `<kind>{FGF}<payload>`. Each site has its own signature, cookies and reply, which its carrier reads.
 */
import { ChallengeError, IndeterminateError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';

/** One site of the software. */
export interface TrackQuerySite {
  /** The name its errors carry. */
  provider: string;
  /** Its scheme and host, without a slash. */
  origin: string;
  /** The page that opens the session, under the origin: `track.php` when left out. */
  page?: string;
  /** The field the number is posted in: `track_number` when left out. */
  field?: string;
  /** The signed lookup address as the tracking page's script holds it, without its random `sj`. */
  lookup: RegExp;
  /** The cookies the page sets that the lookup needs, by name. */
  cookies: readonly string[];
  /** Bot checks a CDN or firewall could put in place of the page. */
  challenge: RegExp;
  maxBytes: number;
}

/** The site's tracking page, which opens the session and signs the lookup's address for it. */
export const trackQueryPage = (site: TrackQuerySite): string => `${site.origin}/${site.page ?? 'track.php'}`;

const REDIRECTS = [301, 302, 303, 307, 308];
// The tracker answers an unknown number in its reply: a missing route is not a missing waybill.
const GONE = [404, 405, 410];
// The site's 403 for a visitor sending too many requests: "server busy, try again later".
const BUSY = /服务器繁忙/;
const COOKIE_VALUE = /^[A-Za-z0-9%._-]{8,512}$/;

/** The signed lookup address the tracking page holds for its session. */
export function trackQueryAddress(site: TrackQuerySite, html: string): string {
  const lookup = site.lookup.exec(html)?.[0];
  if (lookup) return lookup;
  if (site.challenge.test(html.slice(0, 64_000))) throw new ChallengeError(site.provider, `${site.provider} answered its tracking page with a browser check`);
  throw new SchemaError(site.provider, `${site.provider}’s tracking page holds no lookup address`);
}

/** The session cookies the tracking page sets, which the lookup sends back with the signed address. */
function sessionCookies(site: TrackQuerySite, response: Response): string {
  const pairs = new Map<string, string>();
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(';', 1)[0]!.trim();
    const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
    if (site.cookies.includes(name) && COOKIE_VALUE.test(value)) pairs.set(name, pair);
  }
  if (pairs.size !== site.cookies.length) {
    throw new IndeterminateError(site.provider, `${site.provider} did not open an anonymous session`, { reason: 'session_rejected' });
  }
  return site.cookies.map((name) => pairs.get(name)!).join('; ');
}

/** A 403 from the site: its own throttle, or something else refusing the visitor. */
function refused(site: TrackQuerySite, bytes: Uint8Array, what: string): never {
  if (BUSY.test(decodeText(bytes).slice(0, 4_000))) throw new RateLimitedError(site.provider, undefined, `${site.provider} asked to slow down`, { status: 403 });
  throw new ChallengeError(site.provider, `${site.provider} refused its ${what}`, { status: 403 });
}

/**
 * One lookup as the tracking page's script makes it: the page opens a new session, and the number is posted to the
 * address it signed, with its cookies. The reply's text, for the carrier to read. A request left without time fails as
 * a timeout, which a retry can recover.
 */
export async function readTrackQuery(site: TrackQuerySite, number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<string> {
  const deadline = performance.now() + timeoutMs;
  const left = () => Math.max(1, Math.floor(deadline - performance.now()));
  const userAgent = userAgentOf(options.userAgent);
  const pageUrl = trackQueryPage(site);
  const page = await fetchBounded(pageUrl, { method: 'GET', signal, headers: { Accept: 'text/html', 'User-Agent': userAgent } },
    { provider: site.provider, timeoutMs: left(), maxBytes: site.maxBytes, redirect: 'manual',
      allowHttpStatuses: [...REDIRECTS, ...GONE, 403], fetcher: options.fetcher });
  if (page.response.status === 403) refused(site, page.bytes, 'tracking page');
  if (page.response.status !== 200) throw new TransportError(site.provider, `${site.provider} tracking page is unavailable`, { status: page.response.status });
  const lookup = trackQueryAddress(site, decodeText(page.bytes));
  const cookies = sessionCookies(site, page.response);
  signal.throwIfAborted();
  const reply = await fetchBounded(`${site.origin}/${lookup}`, { method: 'POST', signal, body: new URLSearchParams({ [site.field ?? 'track_number']: number }).toString(), headers: {
    Accept: 'text/html, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': userAgent,
    Cookie: cookies, 'X-Requested-With': 'XMLHttpRequest', Origin: site.origin, Referer: pageUrl,
  } }, { provider: site.provider, timeoutMs: left(), maxBytes: site.maxBytes, redirect: 'manual',
    allowHttpStatuses: [...REDIRECTS, ...GONE, 403], fetcher: options.fetcher });
  if (reply.response.status === 403) refused(site, reply.bytes, 'tracking lookup');
  if (reply.response.status !== 200) throw new TransportError(site.provider, `${site.provider} tracking lookup is unavailable`, { status: reply.response.status });
  return decodeText(reply.bytes);
}
