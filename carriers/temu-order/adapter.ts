import type { AdapterEnvironment, AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { validateTemuShareUrl } from '../../core/catalog/urls.js';
import { BudgetExceededError, ChallengeError, IndeterminateError, InputRequiredError, InvalidInputError, SchemaError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { DirectRest } from '../../core/runner/directRest.js';
import { runSteps } from '../../core/runner/index.js';
import { networkRetryStep } from '../../core/runner/networkRetry.js';
import { browserContextProxy } from '../../core/transport/browserRouteTrial.js';
import { fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS } from '../../core/transport/trawl.js';
import { trawlPrivateScrape } from '../../core/transport/trawlPrivate.js';
import { MAX_BYTES, parseTemuOrder, PROVIDER } from './parser.js';

const PAGE_HOST = 'www.temu.com';
const PAGE_PATH = '/bgst_share_express.html';
const REDIRECTS = [301, 302, 303, 307, 308];
const LINK_MS = 8_000;
// The browser opens the page in about 5 seconds.
const BROWSER_MS = 30_000;
const LEAST_BROWSER_MS = 5_000;
// Temu writes the times of a visitor with this cookie on its clock, and names it in the page.
const CLOCK = { name: 'timezone', value: 'UTC', domain: '.temu.com', path: '/' };

/** The link opens the parcel to anyone who has it: no error may carry its address. */
function withoutLink(error: unknown): unknown {
  if (error instanceof UpstreamHttpError) return new UpstreamHttpError(PROVIDER, error.status, error.retryAfterMs);
  if (error instanceof UpstreamNetworkError) return new UpstreamNetworkError(PROVIDER, new Error('Temu tracking link request failed'));
  return error;
}

/**
 * The page a short link opens, asked for in English: `locale_override` is the sharer's region, language and
 * currency, "192~de~CHF". A code Temu does not know leads to its front page.
 */
export function sharedPageUrl(location: string): string {
  let url: URL | undefined;
  try { url = new URL(location, `https://${PAGE_HOST}/`); } catch { /* no address: not the shared page */ }
  if (!url || url.protocol !== 'https:' || url.hostname !== PAGE_HOST || url.pathname !== PAGE_PATH || !url.searchParams.get('record_id')) {
    throw new IndeterminateError(PROVIDER, 'Temu did not open the tracking link', { reason: 'session_rejected' });
  }
  const locale = url.searchParams.get('locale_override')?.split('~');
  if (locale?.length === 3) url.searchParams.set('locale_override', [locale[0], 'en', locale[2]].join('~'));
  return url.href;
}

interface StepArgs { signal: AbortSignal; remainingMs: number }

export class TemuOrderTracker {
  private readonly proxy: string | null;

  constructor(private readonly environment: AdapterEnvironment) {
    const proxy = environment.env.TEMU_ORDER_BROWSER_PROXY_URL?.trim() || null;
    // Checked here, so a mistyped proxy fails at setup with a message that leaves its value out.
    if (proxy) browserContextProxy(proxy);
    this.proxy = environment.trawl ? proxy : null;
  }

  fetch(number: string, trackingUrl: string, context: TrackingContext = {}): Promise<CarrierResult> {
    let link: string;
    try { link = validateTemuShareUrl(trackingUrl); }
    catch (error) { throw new InvalidInputError(PROVIDER, error instanceof Error ? error.message : 'Paste the complete Temu tracking link'); }
    // Temu meets an address that opens many pages in a short time with a puzzle, then on every page for a
    // while: the lookups that follow go straight to the second address when there is one.
    const rest = new DirectRest('temu-order', this.environment.trawl);
    let proxy = rest.resting ? this.proxy : null;
    const read = ({ signal, remainingMs }: StepArgs) => this.read(number, link, signal, remainingMs, proxy);
    return runSteps({ carrier: 'temu-order', budgetMs: context.budgetMs ?? 60_000, signal: context.signal, recorder: this.environment.recorder }, [
      { id: 'trawl', run: async ({ signal, remainingMs }) => {
        const own = proxy === null;
        try { return await read({ signal, remainingMs: this.proxy && own ? remainingMs / 2 : remainingMs }); } catch (error) {
          if (own && error instanceof ChallengeError) rest.refused();
          throw error;
        }
      } },
      { id: 'trawl', enabled: !!this.proxy && proxy === null, recovers: error => error instanceof ChallengeError,
        run: args => { proxy = this.proxy; return read(args); } },
      networkRetryStep(read),
    ]);
  }

  private async read(number: string, link: string, signal: AbortSignal, remainingMs: number, proxy: string | null): Promise<CarrierResult> {
    const trawl = this.environment.trawl;
    // The page answers a plain request with a script that tests the browser.
    if (!trawl) throw new ChallengeError(PROVIDER, 'Temu needs the browser tracking service');
    const started = performance.now();
    const page = sharedPageUrl(await this.location(link, signal, Math.min(LINK_MS, remainingMs)));
    const left = remainingMs - (performance.now() - started);
    const timeoutMs = Math.floor(Math.min(BROWSER_MS, left - Math.min(TRAWL_TRANSPORT_ALLOWANCE_MS, left / 3)));
    if (timeoutMs < LEAST_BROWSER_MS) throw new BudgetExceededError(PROVIDER, remainingMs);
    const answer = await trawlPrivateScrape(trawl, { url: page, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs, cookies: [CLOCK],
      ...(proxy ? { proxy } : {}) },
      { provider: PROVIDER, timeoutMs, signal, fetcher: this.environment.fetcher, maxBytes: 3 * MAX_BYTES,
        requireSolved: false, allowHttpStatuses: [403] });
    signal.throwIfAborted();
    if (answer.statusCode === 403) throw new ChallengeError(PROVIDER, 'Temu refused the tracking page');
    return parseTemuOrder(answer.html, number);
  }

  /** Where the short link leads, read from its redirect without following it. */
  private async location(link: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
    let response;
    try {
      ({ response } = await fetchBounded(link, { signal, headers: { Accept: 'text/html', 'User-Agent': userAgentOf(this.environment.userAgent) } },
        { provider: PROVIDER, timeoutMs, maxBytes: MAX_BYTES, fetcher: this.environment.fetcher, redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404] }));
    } catch (error) { throw withoutLink(error); }
    if (response.status === 403) throw new ChallengeError(PROVIDER, 'Temu refused the tracking link');
    if (response.status === 404) throw new IndeterminateError(PROVIDER, 'Temu did not open the tracking link', { reason: 'session_rejected' });
    const location = REDIRECTS.includes(response.status) ? response.headers.get('location') : null;
    if (!location) throw new SchemaError(PROVIDER, 'Temu answered the tracking link without its page');
    return location;
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new TemuOrderTracker(environment);
  return { id: 'temu-order', recordsSteps: true, steps: ['trawl', 'retry'], track: (input, context) => {
    if (!input.trackingUrl) throw new InputRequiredError(PROVIDER, 'trackingUrl', 'Temu orders are tracked from the link of Temu’s Share tracking button');
    return tracker.fetch(input.number, input.trackingUrl, context);
  } };
};
