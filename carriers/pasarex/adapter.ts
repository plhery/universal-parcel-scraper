import type { AdapterEnvironment, AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, carrierErrorKind, ChallengeError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { HoldKind, serviceTag } from '../../core/runner/holds.js';
import { runSteps, type StepContext } from '../../core/runner/index.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS } from '../../core/transport/trawl.js';
import { MAX_BYTES, normalizePasarexNumber, parsePasarex, PROVIDER } from './parser.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';

export const PASAREX_PAGE = 'https://tracking.pasarex.com/';
export const PASAREX_RESULT = 'https://tracking.pasarex.com/tracking';
/** The longest one browser read may take: the page, its checkbox and pictures, and the form. */
const PASAREX_BROWSER_MS = 60_000;
export const pasarexUrl = (number: string): string => `${PASAREX_PAGE}?${new URLSearchParams({ awb: normalizePasarexNumber(number) })}`;

/**
 * How long lookups go straight to the read through the proxy once the browser service's own address
 * did not get past the checkbox. That address passes now and then however long ago it last failed,
 * so the rest waits out no block: it bounds how often a lookup spends a failing read there before
 * the proxied one, to twice a day, and the own address is still asked that often. Each browser
 * service has its own rest; a host that keeps adapters' holds (`keepAdapterHolds`) keeps it across
 * restarts.
 */
export const PASAREX_OWN_REST_MS = 12 * 3_600_000;
const ownRests = new Map<string, number>();
const ownHolds = new HoldKind('pasarex-own-rest', (key, until) => {
  ownRests.set(key, Math.max(ownRests.get(key) ?? 0, Math.min(until, Date.now() + PASAREX_OWN_REST_MS)));
});

export class PasarexTracker {
  constructor(private readonly environment: AdapterEnvironment) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizePasarexNumber(raw), url = pasarexUrl(number);
    // A residential exit the caller configures, for a checkbox the service's own address could not get past.
    const proxy = this.environment.env.PASAREX_BROWSER_PROXY_URL?.trim() || undefined;
    // Without a proxy the own address is the only read, and it never rests.
    const service = this.environment.trawl?.endpoint?.href;
    const rest = proxy && service ? serviceTag(service) : null;
    const resting = rest !== null && (ownRests.get(rest) ?? 0) > Date.now();
    const read = (step: StepContext, through?: string) => this.read(url, number, step, through);
    return runSteps({ carrier: 'pasarex', recorder: this.environment.recorder, signal: context.signal,
      budgetMs: context.budgetMs ?? (proxy && !resting ? 2 : 1) * (PASAREX_BROWSER_MS + TRAWL_TRANSPORT_ALLOWANCE_MS) }, [
      { id: 'trawl', enabled: !resting, run: async (step) => {
        try { return await read(step); } catch (error) {
          // The checkbox not passed here: the next lookups go straight through the proxy for a while.
          if (rest !== null && error instanceof ChallengeError) this.rest(rest, Date.now() + PASAREX_OWN_REST_MS);
          throw error;
        }
      } },
      { id: 'retry', enabled: proxy !== undefined, recovers: (error) => error instanceof ChallengeError, run: async (step) => {
        try { return await read(step, proxy); } catch (error) {
          // The rest holds while the proxied read gets past the checkbox: once it does not, the next lookup asks the
          // service's own address first again. This lookup does not, as a failed proxied read never falls back to it.
          if (resting && rest !== null && (error instanceof ChallengeError || carrierErrorKind(error) === 'transport')) this.rest(rest, Date.now());
          throw error;
        }
      } },
    ]);
  }

  /** Rests the service's own address until `until`, or ends its rest with a time already passed. */
  private rest(key: string, until: number): void {
    ownRests.set(key, until);
    ownHolds.save(key, until);
  }

  private async read(url: string, number: string, { signal, remainingMs }: StepContext, proxy?: string): Promise<CarrierResult> {
    // The tracker answers only after its reCAPTCHA checkbox: the browser service ticks it and sends the form.
    if (!this.environment.trawl) throw new ChallengeError(PROVIDER, 'PasarEX needs the browser tracking service');
    const allowance = Math.min(TRAWL_TRANSPORT_ALLOWANCE_MS, Math.max(1000, Math.floor(remainingMs / 10)));
    const timeoutMs = Math.floor(Math.min(PASAREX_BROWSER_MS, remainingMs - allowance));
    if (timeoutMs < 8000) throw new BudgetExceededError(PROVIDER, remainingMs);
    try {
      const page = await this.environment.trawl.scrape({ url, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs,
        captureResponses: [PASAREX_RESULT], settleTimeout: timeoutMs, ...(proxy ? { proxy } : {}) }, { provider: PROVIDER, timeoutMs, signal,
        fetcher: this.environment.fetcher, requireSolved: false, captureWindow: 'last', maxBytes: 3 * MAX_BYTES });
      signal.throwIfAborted();
      if (page.url !== url) throw new SchemaError(PROVIDER, 'PasarEX left its tracking page');
      const rows = page.capturedResponses.filter(r => r.url === PASAREX_RESULT);
      if (rows.length > 5) throw new SchemaError(PROVIDER, 'PasarEX returned too many replies');
      let result: CarrierResult | undefined, failure: Error | undefined;
      for (const row of rows) {
        result = undefined;
        if (row.trackingNumberSubmitted !== number) throw new SchemaError(PROVIDER, 'PasarEX did not bind the whole request');
        if (row.error || row.truncated || row.base64Encoded) { failure = new TransportError(PROVIDER, 'PasarEX tracking capture is incomplete'); continue; }
        if ([401, 403, 419, 428].includes(row.status)) { failure = new ChallengeError(PROVIDER, 'PasarEX refused its tracking form', { status: row.status }); continue; }
        if (row.status === 429) {
          const value = Object.entries(row.headers).find(([k]) => k.toLowerCase() === 'retry-after')?.[1];
          failure = new RateLimitedError(PROVIDER, retryAfterMs(value, { dates: false })); continue;
        }
        // The form's endpoint answers a number it does not hold with a notice, so a 404 means the endpoint is gone.
        if (row.status === 404 || row.status === 410) { failure = new SchemaError(PROVIDER, 'PasarEX\'s tracking form is missing'); continue; }
        if (row.status !== 200) { failure = new UpstreamHttpError(PROVIDER, row.status); continue; }
        if (typeof row.body !== 'string' || new TextEncoder().encode(row.body).byteLength > MAX_BYTES) { failure = new TransportError(PROVIDER); continue; }
        let data: unknown; try { data = JSON.parse(row.body); } catch { throw new SchemaError(PROVIDER, 'PasarEX returned invalid tracking JSON'); }
        try { result = parsePasarex(data, number); failure = undefined; }
        catch (error) { if (!(error instanceof Error) || error instanceof SchemaError) throw error; failure = error; }
      }
      if (result) return result;
      if (failure) throw failure;
      if (page.statusCode === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403, 419, 428].includes(page.statusCode)) throw new ChallengeError(PROVIDER, 'PasarEX refused its tracking page', { status: page.statusCode });
      if (page.statusCode >= 400) throw new UpstreamHttpError(PROVIDER, page.statusCode);
      // No status: the browser never opened the tracker, so its checkbox was not reached.
      if (!page.statusCode) throw new TransportError(PROVIDER, 'PasarEX\'s tracking page did not load');
      throw new ChallengeError(PROVIDER, 'PasarEX did not complete its checkbox');
    } catch (error) {
      if (error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
      if (error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
      throw error;
    }
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new PasarexTracker(environment);
  return { id: 'pasarex', steps: ['trawl', 'retry'], recordsSteps: true, track: (input, context) => tracker.fetch(input.number, context) };
};
