
import { decodeText, fetchBounded, parseJsonBytes, UpstreamHttpError, type Egress } from '../../core/transport/index.js';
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

// The API's refusal of the address that asks, whatever it sends: the website's block, or a bare NO_DATA.
const addressRefused = (payload: unknown): boolean => isRecord(payload)
  && (payload.error === 'IP_BLOCKED' || (payload.error === 'NO_DATA' && Object.keys(payload).length === 1));

// An answer that ParcelsApp has no data for the number, which names what it checked.
const withoutData = (payload: unknown): boolean => isRecord(payload) && (payload.error === 'NO_DATA' || payload.error === 'NO_TRACKER');

/**
 * What one address may ask the API. ParcelsApp refused an address for about six hours once it drew some forty
 * answers without data in half an hour, whatever else it asked. So an egress that drew `EGRESS_MISSES` of them
 * in the window only fetches pages until the window moves on, an egress the API refuses rests for as long as
 * that refusal lasted, and one that fails a request rests for a moment.
 */
const EGRESS_MISS_WINDOW_MS = 30 * 60_000;
export const PARCELSAPP_EGRESS_MISSES = 24;
const EGRESS_REFUSED_REST_MS = 6 * 3_600_000;
const EGRESS_FAILED_REST_MS = 5 * 60_000;

interface EgressUse { missesAt: number[]; restUntil: number; turn: number }
/** Each egress's turns and rests, kept for its fetcher: the clients of a process share them, and a restart forgets them. */
const EGRESS_USE = new WeakMap<object, EgressUse>();
let turns = 0;

function useOf(egress: Egress): EgressUse {
  let use = EGRESS_USE.get(egress.fetcher);
  if (!use) EGRESS_USE.set(egress.fetcher, use = { missesAt: [], restUntil: 0, turn: 0 });
  return use;
}

/** Whether a request failed by reaching its own cap rather than by a failure of its route. */
function timedOut(error: unknown): boolean {
  for (let cause = error, depth = 0; cause && depth < 8; cause = (cause as { cause?: unknown }).cause, depth++) {
    if (cause instanceof DOMException && cause.name === 'TimeoutError') return true;
  }
  return false;
}

/**
 * The routes of one read, which a caller passes to `fetch` to learn them. `page` is the route of the page whose
 * ticket the API was last asked with, and `api` the route it was last asked on: `datacenter` for an egress,
 * `default` for the lookup's own. `egressRefused` says the API refused an egress's own request before the
 * lookup's route asked, and `egressTicketRefused` that it refused, on the lookup's route, a ticket an egress fetched.
 */
export interface ParcelsAppRoutes {
  page?: 'datacenter' | 'default';
  api?: 'datacenter' | 'default';
  egressRefused?: boolean;
  egressTicketRefused?: boolean;
}

export class ParcelsAppHttpClient {
  /**
   * `pageEgresses` are a host's cheaper egresses with an address of their own, such as datacenter proxies. One of
   * them reads a lookup whole, the tracking page and then the API with the page's ticket, as a visitor's browser
   * does from one address; the lookup's own route takes over whenever the egress fails or is refused.
   */
  constructor(readonly fetcher?: typeof fetch, readonly pageEgresses: readonly Egress[] = []) {}

  /**
   * Opens the number's tracking page for its ticket, as the website does, then asks the API
   * with it. A page without a ticket leaves the API to answer, with its refusal if it needs one.
   * An egress that has a turn does both. When the API refuses the egress or the egress fails the
   * request, the lookup's own route asks with the same ticket; a page the egress fails to bring or
   * brings without a ticket, and a ticket the API refuses from the lookup's route, leave the lookup
   * to its own route for both, as without the egress.
   */
  async fetch(trackingNumber: string, timeoutMs: number, postcode?: string | null, signal?: AbortSignal, routes: ParcelsAppRoutes = {}): Promise<unknown> {
    const number = numberOf(trackingNumber);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new TypeError('ParcelsApp HTTP timeout must be positive');
    const deadline = performance.now() + timeoutMs;
    const now = Date.now();
    const browser = { 'User-Agent': parcelsAppUserAgent(now), ...parcelsAppClientHints(now) };
    const turn = this.turn(now);
    if (turn) {
      const { egress, use } = turn;
      const ticket = await this.ticket(number, browser, egress.fetcher, Math.min(PAGE_TIMEOUT_MS, timeoutMs / 2), signal)
        .catch((error: unknown) => { if (signal?.aborted) throw error; return undefined; });
      if (!ticket) use.restUntil = Date.now() + EGRESS_FAILED_REST_MS;
      else {
        routes.page = 'datacenter';
        if (turn.api) {
          routes.api = 'datacenter';
          let payload: unknown;
          let answered = true;
          try {
            payload = await this.ask(number, postcode, ticket, browser, deadline, signal, egress.fetcher);
          } catch (error) {
            // A request ParcelsApp held to its cap has no time left for another route, and a caller's abort wants none.
            if (signal?.aborted || timedOut(error)) throw error;
            const status = error instanceof UpstreamHttpError ? error.status : 0;
            const refused = status === 403 || status === 429;
            use.restUntil = Date.now() + (refused ? EGRESS_REFUSED_REST_MS : EGRESS_FAILED_REST_MS);
            if (refused) routes.egressRefused = true;
            answered = false;
          }
          if (answered) {
            if (!addressRefused(payload) && !ticketRefused(payload)) {
              if (withoutData(payload)) use.missesAt.push(Date.now());
              return payload;
            }
            use.restUntil = Date.now() + (addressRefused(payload) ? EGRESS_REFUSED_REST_MS : EGRESS_FAILED_REST_MS);
            routes.egressRefused = true;
          }
        }
        routes.api = 'default';
        const payload = await this.ask(number, postcode, ticket, browser, deadline, signal);
        if (!ticketRefused(payload)) return payload;
        routes.egressTicketRefused = true;
      }
    }
    routes.page = routes.api = 'default';
    const ticket = await this.ticket(number, browser, this.fetcher, Math.min(PAGE_TIMEOUT_MS, deadline - performance.now()), signal);
    return this.ask(number, postcode, ticket, browser, deadline, signal);
  }

  /**
   * The egress that reads this lookup, if one has a turn: among those not resting, one that may still ask the API
   * before one that only fetches pages, and among equals the one that waited longest.
   */
  private turn(now: number): { egress: Egress; use: EgressUse; api: boolean } | undefined {
    let best: { egress: Egress; use: EgressUse; api: boolean } | undefined;
    for (const egress of this.pageEgresses) {
      const use = useOf(egress);
      if (use.restUntil > now) continue;
      use.missesAt = use.missesAt.filter(at => now - at < EGRESS_MISS_WINDOW_MS);
      const api = use.missesAt.length < PARCELSAPP_EGRESS_MISSES;
      if (!best || (api && !best.api) || (api === best.api && use.turn < best.use.turn)) best = { egress, use, api };
    }
    if (best) best.use.turn = ++turns;
    return best;
  }

  private async ticket(number: string, browser: Record<string, string>, fetcher: typeof fetch | undefined, timeoutMs: number,
    signal?: AbortSignal): Promise<string | undefined> {
    const page = await fetchBounded(parcelsAppPage(number), {
      signal, headers: { ...browser, 'Accept-Language': 'en-US,en;q=0.9', Accept: 'text/html,application/xhtml+xml', ...PAGE_FETCH_METADATA },
    }, { provider: 'ParcelsApp', fetcher, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: 1_000_000 });
    return parcelsAppTicket(decodeText(page.bytes));
  }

  private async ask(number: string, postcode: string | null | undefined, ticket: string | undefined, browser: Record<string, string>,
    deadline: number, signal?: AbortSignal, fetcher: typeof fetch | undefined = this.fetcher): Promise<unknown> {
    const { bytes } = await fetchBounded(PARCELSAPP_API, {
      method: 'POST', signal,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Origin: 'https://parcelsapp.com', Referer: parcelsAppPage(number),
        ...browser, 'Accept-Language': 'en-US,en;q=0.9', 'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json, text/javascript, */*; q=0.01', ...PARCELSAPP_API_FETCH_METADATA,
      },
      body: parcelsAppRequest(number, postcode, ticket),
    }, { provider: 'ParcelsApp', fetcher, timeoutMs: Math.max(1, Math.floor(deadline - performance.now())), maxBytes: 2_000_000 });
    return parseJsonBytes(bytes, 'ParcelsApp');
  }
}
