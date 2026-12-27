import { accepted, recognizeFromBrowserLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, IndeterminateError } from '../../core/errors/index.js';
import { PageRest } from '../../core/runner/pageRest.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { challengeWhenBlocked, TRAWL_TRANSPORT_ALLOWANCE_MS, type TrawlClient } from '../../core/transport/trawl.js';
import { LOGGI_MAX_BYTES, loggiTrackingUrl, normalizeLoggiNumber, parseLoggi, PROVIDER } from './parser.js';

export { loggiTrackingUrl, normalizeLoggiNumber, parseLoggi } from './parser.js';

const SERVICE_MS = 30_000;
/** What it gets after a refusal: a page whose check has to be solved takes about ten seconds, and a refusal lasts as long as the time given. */
const REFUSED_SERVICE_MS = 20_000;

export class LoggiTracker {
  constructor(private readonly options: { trawl?: TrawlClient | null; fetcher?: typeof fetch; recorder?: StepRecorder } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}) {
    const number = normalizeLoggiNumber(raw);
    const trawl = this.options.trawl;
    if (!trawl) throw new ChallengeError(PROVIDER, 'Loggi requires the browser tracking service');
    const rest = new PageRest('loggi', trawl);
    return runSteps({ carrier: 'loggi', budgetMs: context.budgetMs ?? SERVICE_MS + TRAWL_TRANSPORT_ALLOWANCE_MS,
      signal: context.signal, recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'trawl', run: ({ signal, remainingMs }) => rest.read(PROVIDER, async () => {
        const timeoutMs = Math.floor(Math.min(rest.refusing ? REFUSED_SERVICE_MS : SERVICE_MS, remainingMs - 2000));
        if (timeoutMs < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
        const url = loggiTrackingUrl(number);
        const page = await trawl.scrape({ url, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs },
          { provider: `TRAWL while fetching ${PROVIDER}`, timeoutMs, signal, fetcher: this.options.fetcher, maxBytes: 3 * LOGGI_MAX_BYTES })
          .catch(challengeWhenBlocked(PROVIDER, 'Loggi refused the browser service at its Cloudflare check'));
        signal.throwIfAborted();
        if (page.url !== url) throw new IndeterminateError(PROVIDER, 'Loggi redirected the requested tracking page');
        return parseLoggi(page.html, number);
      }) },
    ]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new LoggiTracker({ trawl: environment.trawl, fetcher: environment.fetcher, recorder: environment.recorder });
  return { id: 'loggi', recordsSteps: true, steps: ['trawl'], track: (input, context) => tracker.fetch(input.number, context),
    recognizeWithBrowser: (number, context) => accepted(() => normalizeLoggiNumber(number))
      ? recognizeFromBrowserLookup(() => tracker.fetch(number, context)) : Promise.resolve({ known: false, lastActivityAt: null }) };
};
