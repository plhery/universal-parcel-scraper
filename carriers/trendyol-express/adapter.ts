import { accepted, recognizeFromBrowserLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { budgetWhenOutOfTime, TRAWL_TRANSPORT_ALLOWANCE_MS, type TrawlClient } from '../../core/transport/trawl.js';
import { normalizeTrendyolNumber, parseTrendyol, PROVIDER, TRENDYOL_MAX_BYTES, trendyolLookupUrl } from './parser.js';

const SERVICE_MS = 30_000;

export class TrendyolTracker {
  constructor(private readonly options: { trawl?: TrawlClient | null; fetcher?: typeof fetch; recorder?: StepRecorder } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeTrendyolNumber(raw);
    const { trawl, fetcher } = this.options;
    if (!trawl) throw new ChallengeError(PROVIDER, 'Trendyol Express requires the browser tracking service');
    return runSteps({ carrier: 'trendyol-express', budgetMs: context.budgetMs ?? 45_000,
      signal: context.signal, recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'trawl', run: async ({ signal, remainingMs }) => {
      const timeoutMs = Math.floor(Math.min(SERVICE_MS, remainingMs - TRAWL_TRANSPORT_ALLOWANCE_MS));
      if (timeoutMs < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
      const url = trendyolLookupUrl(number);
      // The service asks over HTTP first and opens a browser where Cloudflare wants one.
      const page = await trawl.scrape({ url, maxTier: 3, maxTimeout: timeoutMs }, { provider: PROVIDER, signal, timeoutMs, fetcher,
        requireSolved: false, allowHttpStatuses: [404], maxBytes: TRENDYOL_MAX_BYTES * 6 + 65_536,
      }).catch(budgetWhenOutOfTime(PROVIDER, remainingMs));
      signal.throwIfAborted();
      if (page.url !== url) throw new TransportError(PROVIDER, 'The browser service left the tracking lookup');
      return parseTrendyol(page.html, page.statusCode, number);
    } }]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new TrendyolTracker({ trawl: environment.trawl, fetcher: environment.fetcher, recorder: environment.recorder });
  return { id: 'trendyol-express', recordsSteps: true, steps: ['trawl'], track: (input, context) => tracker.fetch(input.number, context),
    // The only step is the browser service's, so only browser recognition can ask Trendyol Express about a shipment.
    recognizeWithBrowser: (number, context) => accepted(() => normalizeTrendyolNumber(number))
      ? recognizeFromBrowserLookup(() => tracker.fetch(number, context)) : Promise.resolve({ known: false, lastActivityAt: null }) };
};
