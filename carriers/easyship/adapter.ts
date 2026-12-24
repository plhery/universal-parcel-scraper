import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS, type TrawlClient } from '../../core/transport/trawl.js';
import { EASYSHIP_MAX_BYTES, easyshipLookupUrl, easyshipTrackingUrl, isEasyshipBlockPage, normalizeEasyshipNumber, parseEasyshipBody, PROVIDER } from './parser.js';

function httpFailure(status: number, headers: Record<string, string> = {}): void {
  if (status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(Object.entries(headers).find(([key]) => key.toLowerCase() === 'retry-after')?.[1]));
  if ([401, 403].includes(status)) throw new ChallengeError(PROVIDER, 'Easyship refused browser tracking', { status });
  if (status >= 400 && status !== 404) throw new UpstreamHttpError(PROVIDER, status);
  // A 404 carries Easyship's answer: an unknown shipment or a refused page token.
  if (status !== 200 && status !== 404) throw new TransportError(PROVIDER, 'Easyship tracking is unavailable', { status });
}

export class EasyshipTracker {
  constructor(private readonly options: { trawl?: TrawlClient | null; fetcher?: typeof fetch; recorder?: StepRecorder } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeEasyshipNumber(raw), url = easyshipTrackingUrl(number), api = easyshipLookupUrl(number);
    return runSteps({ carrier: 'easyship', budgetMs: context.budgetMs ?? 60_000,
      signal: context.signal, recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'trawl', run: async ({ signal, remainingMs }) => {
      if (!this.options.trawl) throw new ChallengeError(PROVIDER, 'Easyship requires the browser tracking service');
      const timeoutMs = Math.floor(Math.min(40_000, remainingMs - TRAWL_TRANSPORT_ALLOWANCE_MS));
      if (timeoutMs < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
      // TRAWL's Easyship helper lets only the page's own lookup of this id out and passes its reply on.
      const page = await this.options.trawl.scrape({ url, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs,
        captureResponses: [api], settleTimeout: 5000 }, { provider: PROVIDER, signal, timeoutMs, fetcher: this.options.fetcher,
        requireSolved: false, allowHttpStatuses: [401, 403, 404, 429, 503], captureWindow: 'last',
        maxBytes: EASYSHIP_MAX_BYTES * 8 + 65_536 });
      signal.throwIfAborted();
      if (page.statusCode !== 200) httpFailure(page.statusCode);
      if (typeof page.raw.url !== 'string' || page.url !== url) throw new TransportError(PROVIDER, 'Easyship did not return the requested tracking page');
      // The final reply in the bounded sequence stands, including a later refusal.
      const replies = page.capturedResponses.filter(reply => reply.url === api), reply = replies.at(-1);
      if (!reply) {
        if (isEasyshipBlockPage(page.html)) throw new ChallengeError(PROVIDER, 'Easyship has not completed browser verification');
        throw new TransportError(PROVIDER, 'Easyship returned no matching tracking response');
      }
      httpFailure(reply.status, reply.headers);
      if (reply.error === 'challenge-html' || reply.error === 'recaptcha-refused') {
        throw new ChallengeError(PROVIDER, 'Easyship refused browser verification', { status: reply.status });
      }
      if (replies.length > 4 || reply.error || reply.truncated || reply.base64Encoded || reply.body === null) throw new TransportError(PROVIDER, 'Easyship returned an incomplete tracking response');
      if (new TextEncoder().encode(reply.body).byteLength > EASYSHIP_MAX_BYTES) throw new SchemaError(PROVIDER, 'Easyship returned excessive tracking data');
      return parseEasyshipBody(reply.body, number);
    } }]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new EasyshipTracker({ trawl: environment.trawl, fetcher: environment.fetcher, recorder: environment.recorder });
  return { id: 'easyship', recordsSteps: true, steps: ['trawl'], track: (input, context) => tracker.fetch(input.number, context) };
};
