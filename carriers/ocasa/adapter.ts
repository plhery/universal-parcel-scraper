import type { AdapterEnvironment, AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS, type TrawlCapturedResponse } from '../../core/transport/trawl.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { normalizeOcasaNumber, OCASA_MAX_BYTES, parseOcasa, PROVIDER } from './parser.js';

/** The lookup the page posts, with the number and its reCAPTCHA token in the body. */
export const OCASA_API = 'https://tracking.ocasa.com/api/tracking/search';
/** The tracker's page, which looks up the number in its address by itself. */
export const ocasaPageUrl = (number: string): string => `https://tracking.ocasa.com/seguimiento?numero=${number}`;
// A lookup OCASA's own gateway gives up on is answered after half a minute.
const PAGE_MS = 45_000;
const MIN_PAGE_MS = 8_000;

function httpFailure(status: number, headers: Record<string, string> = {}): void {
  const retryAfter = retryAfterMs(Object.entries(headers).find(([name]) => name.toLowerCase() === 'retry-after')?.[1]);
  if (status === 429) throw new RateLimitedError(PROVIDER, retryAfter);
  // The API answers a token it does not accept with a 400.
  if ([400, 401, 403, 428].includes(status)) throw new ChallengeError(PROVIDER, 'OCASA refused guest verification', { status });
  if (status !== 200) throw new UpstreamHttpError(PROVIDER, status, retryAfter);
}

function readReply(reply: TrawlCapturedResponse, number: string): CarrierResult {
  httpFailure(reply.status, reply.headers);
  if (reply.error || reply.truncated || reply.base64Encoded || reply.body === null
    || new TextEncoder().encode(reply.body).byteLength > OCASA_MAX_BYTES) throw new TransportError(PROVIDER, 'OCASA returned an incomplete tracking reply');
  let data: unknown;
  try { data = JSON.parse(reply.body); } catch { throw new SchemaError(PROVIDER, 'OCASA returned invalid tracking JSON'); }
  return parseOcasa(data, number);
}

export class OcasaTracker {
  constructor(private readonly environment: Pick<AdapterEnvironment, 'trawl' | 'fetcher' | 'recorder'>) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeOcasaNumber(raw);
    return runSteps({ carrier: 'ocasa', budgetMs: context.budgetMs ?? 60_000 + TRAWL_TRANSPORT_ALLOWANCE_MS, signal: context.signal,
      recorder: this.environment.recorder }, [
      { id: 'trawl', run: ({ signal, remainingMs }) => this.browser(number, signal, remainingMs) },
    ]);
  }

  // Every lookup needs a reCAPTCHA token, which the page gets for itself: the
  // page asks, and the browser service hands back the reply.
  private async browser(number: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> {
    const { trawl, fetcher } = this.environment;
    if (!trawl) throw new ChallengeError(PROVIDER, 'OCASA needs the browser tracking service');
    const allowance = Math.min(TRAWL_TRANSPORT_ALLOWANCE_MS, Math.max(1000, Math.floor(remainingMs / 10)));
    const timeoutMs = Math.floor(Math.min(PAGE_MS, remainingMs - allowance));
    if (timeoutMs < MIN_PAGE_MS) throw new BudgetExceededError(PROVIDER, remainingMs);
    try {
      const page = await trawl.scrape({ url: ocasaPageUrl(number), skipHttp: true, maxTier: 3, maxTimeout: timeoutMs,
        captureResponses: [OCASA_API], settleTimeout: timeoutMs }, { provider: PROVIDER, timeoutMs, signal, fetcher,
        maxBytes: 4 * OCASA_MAX_BYTES, requireSolved: false, captureWindow: 'last' });
      signal.throwIfAborted();
      const reply = page.capturedResponses.filter((row) => row.url === OCASA_API).at(-1);
      if (reply) return readReply(reply, number);
      httpFailure(page.statusCode);
      throw new TransportError(PROVIDER, 'OCASA returned no tracking reply');
    } catch (error) {
      // The browser service's own error can hold the number or the page's session.
      if (error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
      if (error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
      throw error;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new OcasaTracker(environment);
  return { id: 'ocasa', recordsSteps: true, steps: ['trawl'], track: (input, context) => tracker.fetch(input.number, context) };
};
