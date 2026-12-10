import type { AdapterEnvironment, AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import type { StepRecord, StepRecorder } from '../../core/telemetry/index.js';
import { browserContextProxy } from '../../core/transport/browserRouteTrial.js';
import { decodeText, fetchBounded } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS } from '../../core/transport/trawl.js';
import { API, decodeTurkishCargo, isBlocked, MAX_BYTES, normalizeTurkishCargoNumber, ORIGIN, PAGE, parseTurkishCargo, provider, trackingRequest, turkishCargoPageUrl } from './parser.js';

export { normalizeTurkishCargoNumber, parseTurkishCargo, turkishCargoPageUrl } from './parser.js';

// The service answers only a browser's User-Agent; a client naming itself gets PerimeterX's block page.
const BROWSER_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const DIRECT_TIMEOUT_MS = 10_000;
const BROWSER_TIMEOUT_MS = 30_000;

type Route = NonNullable<StepRecord['networkRoute']>;

/** One lookup's browser-service reads: the latest one's route, how many, and whether it returned dated history. */
interface ReadRoute { route: Route | null; reads: number; history: boolean }

const refusal = (status: number) => new ChallengeError(provider, 'Turkish Cargo refused the tracking request', { status });

export class TurkishCargoTracker {
  private readonly fallbackProxy: string | null;

  constructor(private readonly environment: AdapterEnvironment) {
    const proxy = environment.env.TURKISH_CARGO_FALLBACK_PROXY_URL?.trim() || null;
    // Checked here, so a mistyped proxy fails at setup with a message that leaves its value out.
    if (proxy) browserContextProxy(proxy);
    this.fallbackProxy = proxy;
  }

  /** The recorder, with each browser-service read's route, attempt and dated history on its step. */
  private routed(read: ReadRoute): StepRecorder {
    const recorder = this.environment.recorder;
    return {
      step: record => recorder.step(read.route && record.step === 'trawl' ? { ...record, networkRoute: read.route,
        networkAttempt: read.reads > 1 ? 'retry' : 'initial', historyAvailable: read.history } : record),
      lookup: record => recorder.lookup(record),
    };
  }

  /** The tracking page's own request, from the host's address. */
  async direct(number: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(API, {
      method: 'POST', signal, body: trackingRequest(number),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: ORIGIN, Referer: PAGE, 'User-Agent': BROWSER_USER_AGENT },
    }, { provider, fetcher: this.environment.fetcher, timeoutMs: Math.max(1, Math.floor(Math.min(DIRECT_TIMEOUT_MS, remainingMs))),
      maxBytes: MAX_BYTES, allowHttpStatuses: [401, 403, 428, 429] });
    const body = decodeText(bytes);
    if (response.status === 429) throw new RateLimitedError(provider, retryAfterMs(response.headers.get('retry-after')));
    if (response.status !== 200 || isBlocked(body)) throw refusal(response.status);
    return parseTurkishCargo(decodeTurkishCargo(body), number);
  }

  /**
   * The tracking page in the browser service, which searches the waybill named in its address. Through
   * the fallback proxy the service opens the whole context there, never on its own address.
   */
  async browser(number: string, signal: AbortSignal, remainingMs: number, proxy: string | null, read: ReadRoute): Promise<CarrierResult> {
    const trawl = this.environment.trawl;
    if (!trawl) throw new ChallengeError(provider, 'Turkish Cargo needs the browser tracking service');
    const allowance = Math.min(TRAWL_TRANSPORT_ALLOWANCE_MS, Math.max(1000, Math.floor(remainingMs / 10)));
    const timeoutMs = Math.floor(Math.min(BROWSER_TIMEOUT_MS, remainingMs - allowance));
    if (timeoutMs < 5000) throw new BudgetExceededError(provider, remainingMs);
    read.route = proxy ? 'residential' : 'default';
    read.reads += 1;
    read.history = false;
    const url = turkishCargoPageUrl(number);
    try {
      const page = await trawl.scrape({ url, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs, captureResponses: [API],
        settleTimeout: timeoutMs, ...(proxy ? { proxy } : {}) },
      { provider, timeoutMs, signal, maxBytes: 4 * MAX_BYTES, requireSolved: false, captureWindow: 'last' });
      signal.throwIfAborted();
      const replies = page.capturedResponses.filter(row => row.url === API);
      if (replies.length > 5) throw new SchemaError(provider, 'Turkish Cargo returned too many tracking replies');
      if (replies.some(row => row.trackingNumberSubmitted !== number)) throw new SchemaError(provider, 'Turkish Cargo did not bind the whole tracking request');
      const row = replies.at(-1);
      if (!row) {
        if ([401, 403, 428].includes(page.statusCode)) throw refusal(page.statusCode);
        if (page.statusCode === 429) throw new RateLimitedError(provider);
        if (page.statusCode >= 400) throw new UpstreamHttpError(provider, page.statusCode);
        throw new TransportError(provider, 'Turkish Cargo did not capture its tracking reply');
      }
      const retryAfter = retryAfterMs(Object.entries(row.headers).find(([key]) => key.toLowerCase() === 'retry-after')?.[1]);
      if ([401, 403, 428].includes(row.status)) throw refusal(row.status);
      if (row.status === 429) throw new RateLimitedError(provider, retryAfter);
      if (row.status !== 200) throw new UpstreamHttpError(provider, row.status, retryAfter);
      if (row.error || row.truncated || row.base64Encoded || typeof row.body !== 'string'
        || new TextEncoder().encode(row.body).byteLength > MAX_BYTES) throw new TransportError(provider, 'Turkish Cargo returned incomplete tracking data');
      const result = parseTurkishCargo(decodeTurkishCargo(row.body), number);
      read.history = Boolean(result.events?.some(event => event.time || event.local_time));
      return result;
    } catch (error) {
      // The outer browser-service request can contain the input or the proxy.
      if (error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
      if (error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
      throw error;
    }
  }

  fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeTurkishCargoNumber(raw);
    const read: ReadRoute = { route: null, reads: 0, history: false };
    const proxy = this.environment.trawl ? this.fallbackProxy : null;
    return runSteps({ carrier: provider, recorder: this.routed(read), signal: context.signal,
      budgetMs: context.budgetMs ?? 60_000 + TRAWL_TRANSPORT_ALLOWANCE_MS }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.direct(number, signal, remainingMs) },
      { id: 'trawl', enabled: !!this.environment.trawl,
        run: ({ signal, remainingMs }) => this.browser(number, signal, proxy ? remainingMs / 2 : remainingMs, null, read) },
      // PerimeterX refuses datacenter addresses: a read it refused on the service's own address goes once through the proxy.
      { id: 'trawl', enabled: !!proxy, recovers: error => error instanceof ChallengeError && read.route === 'default',
        run: ({ signal, remainingMs }) => this.browser(number, signal, remainingMs, proxy, read) },
    ]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new TurkishCargoTracker(environment);
  return { id: provider, recordsSteps: true, steps: ['direct', 'trawl'], track: (input, context) => tracker.fetch(input.number, context) };
};
