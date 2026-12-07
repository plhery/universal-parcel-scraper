
import { decodeText, fetchBounded, parseJsonBytes, type Egress } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { numberOf } from '../shared/result.js';

export const PARCELSAPP_API = 'https://parcelsapp.com/api/v2/parcels';

/** How long the tracking page may take, within the lookup's cap. */
const PAGE_TIMEOUT_MS = 10_000;

/** The tracking page, which issues the ticket the API asks for. */
export const parcelsAppPage = (number: string): string => `https://parcelsapp.com/en/tracking/${number}`;

/**
 * The ticket the tracking page issues (`window.parcelsTicket`), signed by ParcelsApp for the
 * requesting network and the time it was issued; the session cookie is not needed with it.
 */
export function parcelsAppTicket(html: string): string | undefined {
  return /window\.parcelsTicket\s*=\s*"([A-Za-z0-9+/=_.-]{16,400})"/.exec(html)?.[1];
}

// Public frontend protocol: no session or issued secret, from the tracking bundle
// (packs/js/application-….js on dvow0vltefbxy.cloudfront.net). The website accepts
// this fixed telemetry profile of Chrome on a Mac, including its documented
// "undefined" stack fallback, when the window's inner size (third) fits inside its
// outer size (first). It refuses a window larger inside than outside, a request
// without Accept-Language, jQuery's JSON Accept or Chrome's client hints, and a
// User-Agent that names no browser or an outdated Chrome, with a bare NO_DATA. The
// checksum below binds the profile to each number. The ticket (pt) comes from the
// tracking page; the detected-carrier field the page adds is not required. The API
// refuses a request without the page's sensor (s2) with a bare NO_DATA as well, and
// one without the fetch metadata Chrome adds to the page's own request.
const CHROME_142_RELEASE = Date.UTC(2025, 9, 28);
const CHROME_RELEASE_CYCLE_MS = 28 * 86_400_000;

/** The major version Chrome's four-week stable releases have reached. */
const chromeMajor = (now: number): number => 142 + Math.max(0, Math.floor((now - CHROME_142_RELEASE) / CHROME_RELEASE_CYCLE_MS));

/** Desktop Chrome on a Mac, at the major version Chrome's four-week stable releases have reached. */
export function parcelsAppUserAgent(now = Date.now()): string {
  return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor(now)}.0.0.0 Safari/537.36`;
}

// Chrome's GREASE brand and brand order, both chosen by the major version (Chromium's user_agent_utils.cc).
const GREASE_CHARS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
const GREASE_VERSIONS = ['8', '99', '24'];
const BRAND_ORDERS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] as const;

/**
 * The client hints desktop Chrome on a Mac sends with each request, for the same version as
 * `parcelsAppUserAgent`. ParcelsApp's API answers a request without them with a bare NO_DATA.
 */
export function parcelsAppClientHints(now = Date.now()): Record<string, string> {
  const major = chromeMajor(now);
  const [grease, chromium, chrome] = BRAND_ORDERS[major % BRAND_ORDERS.length]!;
  const brands: string[] = [];
  const char = (seed: number) => GREASE_CHARS[seed % GREASE_CHARS.length];
  brands[grease] = `"Not${char(major)}A${char(major + 1)}Brand";v="${GREASE_VERSIONS[major % GREASE_VERSIONS.length]}"`;
  brands[chromium] = `"Chromium";v="${major}"`;
  brands[chrome] = `"Google Chrome";v="${major}"`;
  return { 'Sec-CH-UA': brands.join(', '), 'Sec-CH-UA-Mobile': '?0', 'Sec-CH-UA-Platform': '"macOS"' };
}

/** The fetch metadata Chrome sends when the address bar opens the tracking page. */
const PAGE_FETCH_METADATA = {
  'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-User': '?1', 'Sec-Fetch-Dest': 'document', 'Upgrade-Insecure-Requests': '1',
};

/** The fetch metadata Chrome adds to the page's own request to the API. A request without it gets a bare NO_DATA. */
export const PARCELSAPP_API_FETCH_METADATA = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };

const TELEMETRY = '1470x832,1470x832,1470x709,no,MacIntel,Gecko,Mozilla,Netscape,Google Inc.,true,true,'
  + 'Google Inc. (Apple),ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version),true,true,'
  + Buffer.from('parcelsapp.com').toString('base64') + ',' + Buffer.from('undefined').toString('base64');

/** MurmurHash2 with the public website's seed, over ASCII protocol data. */
export function parcelsAppChecksum(text: string): number {
  const bytes = Buffer.from(text, 'ascii');
  let hash = 978 ^ bytes.length;
  let offset = 0;
  for (; offset + 4 <= bytes.length; offset += 4) {
    let block = Math.imul(bytes.readUInt32LE(offset), 0x5bd1e995);
    block ^= block >>> 24;
    hash = Math.imul(hash, 0x5bd1e995) ^ Math.imul(block, 0x5bd1e995);
  }
  const remaining = bytes.length - offset;
  if (remaining >= 3) hash ^= bytes[offset + 2]! << 16;
  if (remaining >= 2) hash ^= bytes[offset + 1]! << 8;
  if (remaining >= 1) hash = Math.imul(hash ^ bytes[offset]!, 0x5bd1e995);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0x5bd1e995);
  return (hash ^ hash >>> 15) >>> 0;
}

/** FNV-1a over a string's UTF-16 code units, as the website's sensor hashes its readings. */
function fnv1a(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619) >>> 0;
  return hash;
}

/** The nonce a ticket carries, the third field of its signed part, which the sensor's checksum covers. */
export function parcelsAppNonce(ticket: string | null | undefined): string | null {
  if (!ticket) return null;
  const field = Buffer.from(ticket.split('.')[0]!.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('latin1').split('.')[2] ?? '';
  return /^[0-9a-f]{16}$/.test(field) ? field : null;
}

/**
 * The sensor (s2) the tracking bundle adds to each request: the browser's readings for the telemetry
 * profile above, an M1 Mac's window with nothing typed or scrolled, its page loaded over HTTP/1.1 as
 * parcelsapp.com serves it, then a checksum over the ticket's nonce and the readings. The readings
 * that depend on a worker and idle time are left out, as a request made right after the page loads
 * leaves them.
 */
export function parcelsAppSensor(ticket?: string | null, now = Date.now()): string {
  const readings = `v2.n0.cC${chromeMajor(now)}~M.f1v.i0-0-0.r1-1-l.l40-25-http.h8-32.x20-0-38.Pp.b1470x832~0x123~M`;
  return `${readings}.~${fnv1a((parcelsAppNonce(ticket) ?? '') + readings).toString(36)}`;
}

export function parcelsAppRequest(trackingNumber: string, postcode?: string | null, ticket?: string | null): URLSearchParams {
  const number = numberOf(trackingNumber);
  // The bundle shifts ASCII by 2 * sum([1,2,8,4,5,6,7,5]) modulo 126,
  // URI-encodes it, then lets jQuery form-encode it a second time.
  const shifted = [...number].map((char) => String.fromCharCode((char.charCodeAt(0) + 76) % 126)).join('');
  const params = new URLSearchParams({
    trackingId: encodeURIComponent(shifted), carrier: 'Auto-Detect', language: 'en', country: 'Unknown',
    platform: 'web-desktop', wd: 'false', c: 'true', p: '5', l: '3',
    se: `${TELEMETRY},${TELEMETRY.length},${number.length},${parcelsAppChecksum(encodeURIComponent(number) + TELEMETRY)}`,
  });
  if (ticket) { params.set('pt', ticket); params.set('ptv', '1'); }
  const zipcode = postcode?.trim();
  if (zipcode) params.set('extra[zipcode]', zipcode);
  params.set('s2', parcelsAppSensor(ticket));
  return params;
}

// The API's refusal of a ticket another network fetched: the ticket refused outright, or a bare NO_DATA.
const ticketRefused = (payload: unknown): boolean => isRecord(payload) && (payload.error === 'TICKET'
  || payload.error === 'RELOAD' || (payload.error === 'NO_DATA' && Object.keys(payload).length === 1));

/**
 * The routes of one read, which a caller passes to `fetch` to learn them: the API is always asked on the lookup's own
 * route. `page` is the route of the page whose ticket it was asked with, and `egressTicketRefused` says the API first
 * refused a ticket an egress fetched.
 */
export interface ParcelsAppRoutes {
  page?: 'datacenter' | 'default';
  egressTicketRefused?: boolean;
}

export class ParcelsAppHttpClient {
  private turn = 0;

  /**
   * `pageEgresses` are a host's cheaper egresses, such as datacenter proxies. The tracking page carries most of
   * a lookup's bytes and no shipment, so they take turns fetching it; the API keeps the lookup's own route.
   */
  constructor(readonly fetcher?: typeof fetch, readonly pageEgresses: readonly Egress[] = []) {}

  /**
   * Opens the number's tracking page for its ticket, as the website does, then asks the API
   * with it. A page without a ticket leaves the API to answer, with its refusal if it needs one.
   * A page an egress fails to bring or brings without a ticket, and a ticket the API refuses from
   * it, leave the lookup to its own route for both, as without the egress.
   */
  async fetch(trackingNumber: string, timeoutMs: number, postcode?: string | null, signal?: AbortSignal, routes: ParcelsAppRoutes = {}): Promise<unknown> {
    const number = numberOf(trackingNumber);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new TypeError('ParcelsApp HTTP timeout must be positive');
    const deadline = performance.now() + timeoutMs;
    const now = Date.now();
    const browser = { 'User-Agent': parcelsAppUserAgent(now), ...parcelsAppClientHints(now) };
    const egress = this.pageEgresses.length ? this.pageEgresses[this.turn++ % this.pageEgresses.length] : undefined;
    if (egress) {
      const ticket = await this.ticket(number, browser, egress.fetcher, Math.min(PAGE_TIMEOUT_MS, timeoutMs / 2), signal)
        .catch((error: unknown) => { if (signal?.aborted) throw error; return undefined; });
      if (ticket) {
        routes.page = 'datacenter';
        const payload = await this.ask(number, postcode, ticket, browser, deadline, signal);
        if (!ticketRefused(payload)) return payload;
        routes.egressTicketRefused = true;
      }
    }
    routes.page = 'default';
    const ticket = await this.ticket(number, browser, this.fetcher, Math.min(PAGE_TIMEOUT_MS, deadline - performance.now()), signal);
    return this.ask(number, postcode, ticket, browser, deadline, signal);
  }

  private async ticket(number: string, browser: Record<string, string>, fetcher: typeof fetch | undefined, timeoutMs: number,
    signal?: AbortSignal): Promise<string | undefined> {
    const page = await fetchBounded(parcelsAppPage(number), {
      signal, headers: { ...browser, 'Accept-Language': 'en-US,en;q=0.9', Accept: 'text/html,application/xhtml+xml', ...PAGE_FETCH_METADATA },
    }, { provider: 'ParcelsApp', fetcher, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: 1_000_000 });
    return parcelsAppTicket(decodeText(page.bytes));
  }

  private async ask(number: string, postcode: string | null | undefined, ticket: string | undefined, browser: Record<string, string>,
    deadline: number, signal?: AbortSignal): Promise<unknown> {
    const { bytes } = await fetchBounded(PARCELSAPP_API, {
      method: 'POST', signal,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Origin: 'https://parcelsapp.com', Referer: parcelsAppPage(number),
        ...browser, 'Accept-Language': 'en-US,en;q=0.9', 'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json, text/javascript, */*; q=0.01', ...PARCELSAPP_API_FETCH_METADATA,
      },
      body: parcelsAppRequest(number, postcode, ticket),
    }, { provider: 'ParcelsApp', fetcher: this.fetcher, timeoutMs: Math.max(1, Math.floor(deadline - performance.now())), maxBytes: 2_000_000 });
    return parseJsonBytes(bytes, 'ParcelsApp');
  }
}
