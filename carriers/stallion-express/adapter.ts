import { accepted, recognizeFromBrowserLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { budgetWhenOutOfTime, TRAWL_TRANSPORT_ALLOWANCE_MS, type TrawlCapturedResponse, type TrawlClient } from '../../core/transport/trawl.js';
import { normalizeStallionNumber, parseStallionPage, PROVIDER, STALLION_ANSWER, STALLION_MAX_BYTES } from './parser.js';

/** The tracking page, which looks its `tracking` parameter up at once. */
export const STALLION_PAGE = 'https://stallion.ca/track/';
/** The lookup the page makes with its Turnstile token. */
export const STALLION_ENDPOINT = 'https://stallion.ca/api/tracking';

export const stallionPageUrl = (number: string) => `${STALLION_PAGE}?tracking=${number}`;

const headerOf = (reply: TrawlCapturedResponse, name: string) =>
  Object.entries(reply.headers).find(([key]) => key.toLowerCase() === name)?.[1];

/** A refusal of the page's own lookup. Its answer for an unknown number is a JSON 404, which the page words. */
function refusal(reply: TrawlCapturedResponse): void {
  const { status } = reply;
  if (status === 200 || (status === 404 && /^application\/json\b/i.test(headerOf(reply, 'content-type') ?? ''))) return;
  if (status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(headerOf(reply, 'retry-after')));
  if (status === 401 || status === 403) throw new ChallengeError(PROVIDER, 'Stallion Express refused the page’s verification', { status });
  if (status >= 500) throw new UpstreamHttpError(PROVIDER, status);
  throw new TransportError(PROVIDER, 'Stallion Express tracking lookup is unavailable', { status: status || undefined });
}

export class StallionTracker {
  constructor(private readonly options: { trawl?: TrawlClient | null; fetcher?: typeof fetch; recorder?: StepRecorder } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const { number } = normalizeStallionNumber(raw);
    const url = stallionPageUrl(number);
    return runSteps({ carrier: 'stallion-express', budgetMs: context.budgetMs ?? 50_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'trawl', run: async ({ signal, remainingMs }) => {
      if (!this.options.trawl) throw new ChallengeError(PROVIDER, 'Stallion Express requires the browser tracking service');
      const timeoutMs = Math.floor(Math.min(35_000, remainingMs - TRAWL_TRANSPORT_ALLOWANCE_MS));
      if (timeoutMs < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
      const page = await this.options.trawl.scrape({ url, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs,
        contentWaitForSelector: STALLION_ANSWER, captureResponses: [STALLION_ENDPOINT],
      }, { provider: PROVIDER, signal, timeoutMs, fetcher: this.options.fetcher, captureWindow: 'last',
        // JSON can escape each source character; the decoded page has its own cap.
        maxBytes: STALLION_MAX_BYTES * 6 + 65_536 }).catch(budgetWhenOutOfTime(PROVIDER, remainingMs));
      signal.throwIfAborted();
      if (page.url !== url) throw new TransportError(PROVIDER, 'Stallion Express did not return the requested tracking page');
      if (new TextEncoder().encode(page.html).byteLength > STALLION_MAX_BYTES) {
        throw new SchemaError(PROVIDER, 'Stallion Express returned an oversized tracking page');
      }
      // The last lookup of the page stands. Its body comes compressed, which the browser service leaves
      // unread, so the answer is the one the page shows.
      const reply = page.capturedResponses.filter(entry => entry.url === STALLION_ENDPOINT).at(-1);
      if (!reply) throw new ChallengeError(PROVIDER, 'Stallion Express has not finished the page’s verification');
      refusal(reply);
      return parseStallionPage(page.html, number, reply.status === 404);
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new StallionTracker({ trawl: environment.trawl, fetcher: environment.fetcher, recorder: environment.recorder });
  return {
    id: 'stallion-express', recordsSteps: true, steps: ['trawl'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognizeWithBrowser: (number, context) => accepted(() => normalizeStallionNumber(number))
      ? recognizeFromBrowserLookup(() => tracker.fetch(number, context)) : Promise.resolve({ known: false, lastActivityAt: null }),
  };
};
