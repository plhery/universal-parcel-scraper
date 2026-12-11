import { accepted, recognizeFromBrowserLookup, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, carrierErrorKind, ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { recoverableByDefault, runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, parseJsonBytes, TRAWL_TRANSPORT_ALLOWANCE_MS, userAgentOf, type TrawlClient } from '../../core/transport/index.js';
import { CDEK_ERRORS, CDEK_MAX_BYTES, cdekErrorCode, normalizeCdekNumber, parseCdek, PROVIDER } from './parser.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { CDEK_SITE_API, cdekSiteOrder, cdekSitePage, readCdekSite } from './site.js';

// The guest lookup of CDEK's app and of its order page on my.cdek.ru. It asks
// for no key, cookie or phone confirmation. The tracker on www.cdek.ru sits
// behind ServicePipe's bot check; only TRAWL's browser asks it, for an order
// the app's service does not know.
export const CDEK_ENDPOINT = 'https://my.cdek.ru/api/lkfl/v3/tracing/trackInfoBeta/';
// The service's own refusals come with a JSON code; 404 is also its answer for an unknown number.
const ANSWERS = [400, 403, 404, 422, 429];
// ServicePipe's bot check, which fronts CDEK's sites and can answer with HTTP 200.
const BLOCKED = /servicepipe\.tech|js-challenge-loader|id_captcha_frame_div|get_cookie_spsn|<title>\s*(?:403 )?Forbidden/i;

// The site's page loads its scripts and passes the bot check before it asks for the order.
const SITE_MAX_MS = 45_000;

export class CdekTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; trawl?: TrawlClient | null } = {}) {}

  /** `browser: false` keeps the lookup to the app's service, as recognition does. */
  async fetch(raw: string, context: TrackingContext = {}, { browser = true }: { browser?: boolean } = {}): Promise<CarrierResult> {
    const number = normalizeCdekNumber(raw);
    const order = browser && this.options.trawl ? cdekSiteOrder(number) : null;
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(`${CDEK_ENDPOINT}${encodeURIComponent(number)}`, {
        signal, headers: { Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) },
      }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: CDEK_MAX_BYTES,
        allowHttpStatuses: ANSWERS, fetcher: this.options.fetcher });
      let payload: unknown;
      try { payload = parseJsonBytes(bytes, PROVIDER); }
      catch (cause) {
        if (response.status === 403 || BLOCKED.test(decodeText(bytes.subarray(0, 64_000)))) {
          throw new ChallengeError(PROVIDER, 'CDEK answered with its bot check', { cause });
        }
        if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after'), { dates: false, maxDigits: 6 }), undefined, { cause });
        if (!response.ok) throw new TransportError(PROVIDER, `CDEK tracking service answered HTTP ${response.status}`, { cause });
        throw new SchemaError(PROVIDER, 'CDEK returned invalid tracking JSON', { cause });
      }
      if (response.ok) return parseCdek(payload, number);
      switch (cdekErrorCode(payload)) {
        // Only the service's own notice is a missing order; a missing route is not.
        case CDEK_ERRORS.notFound: throw new NotFoundError(PROVIDER);
        case CDEK_ERRORS.limit: throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after'), { dates: false, maxDigits: 6 }), 'CDEK limits how many numbers a client tracks');
        case CDEK_ERRORS.later: throw new IndeterminateError(PROVIDER, 'CDEK asked to try the number again later');
        case CDEK_ERRORS.short:
        case CDEK_ERRORS.long: throw new InvalidInputError(PROVIDER, 'CDEK refused the number\'s length', { reason: 'wrong_number' });
      }
      if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after'), { dates: false, maxDigits: 6 }));
      if (response.status === 403) throw new ChallengeError(PROVIDER, 'CDEK refused the guest lookup');
      throw new TransportError(PROVIDER, `CDEK tracking service answered HTTP ${response.status}`);
    };
    // A request that fails to reach CDEK, or hangs, gets one more try: the
    // first gets half of the budget, so the retry fits in the rest. With the
    // site to ask after them, both keep to fifteen seconds.
    const http = (remainingMs: number) => (order ? Math.min(15_000, remainingMs) : remainingMs);
    return runSteps({ carrier: 'cdek', budgetMs: context.budgetMs ?? (order ? 60_000 : 15_000), signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(http(remainingMs))) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, order ? Math.min(7_500, remainingMs) : remainingMs)),
      // An order the app's service does not know, or cannot answer for, may still be on the site's tracker.
      { id: 'trawl', enabled: order !== null, recovers: error => error instanceof NotFoundError || recoverableByDefault(error),
        run: ({ signal, remainingMs }) => this.site(order!, signal, remainingMs) },
    ]);
  }

  /** The site's tracker page in TRAWL's browser, and the order's reply it captures. */
  async site(order: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> {
    const trawl = this.options.trawl;
    if (!trawl) throw new ChallengeError(PROVIDER, 'CDEK\'s site tracker needs the browser tracking service');
    // TRAWL answers within its own time; the rest of the budget carries that answer back.
    const allowance = Math.min(TRAWL_TRANSPORT_ALLOWANCE_MS, Math.max(1_000, Math.floor(remainingMs / 10)));
    const timeoutMs = Math.floor(Math.min(SITE_MAX_MS, remainingMs - allowance));
    if (timeoutMs < 8_000) throw new BudgetExceededError(PROVIDER, remainingMs);
    const page = await trawl.scrape({ url: cdekSitePage(order), skipHttp: true, maxTier: 3, maxTimeout: timeoutMs,
      captureResponses: [CDEK_SITE_API], settleTimeout: 5_000 }, {
      provider: 'TRAWL while fetching CDEK', timeoutMs, maxBytes: 2_000_000, fetcher: this.options.fetcher, signal });
    return readCdekSite(page, order);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CdekTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent,
    trawl: environment.trawl });
  return {
    id: 'cdek', recordsSteps: true, steps: ['direct', 'retry', 'trawl'],
    track: (input, context) => tracker.fetch(input.number, context),
    // Recognition asks the app's service; the catalog keeps it to the waybills that service knows.
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context, { browser: false }),
      () => accepted(() => normalizeCdekNumber(number))),
    // An AK order the app's service does not know is confirmed on the site's tracker alone. A throttle, a
    // malformed reply or a refused number from an earlier read stands, and the page is not asked.
    recognizeWithBrowser: (number, context, previous) => {
      if (['rate_limited', 'schema', 'invalid_input'].includes(carrierErrorKind(previous) ?? '')) return Promise.reject(previous);
      const order = accepted(() => normalizeCdekNumber(number)) ? cdekSiteOrder(normalizeCdekNumber(number)) : null;
      if (!order) return Promise.resolve({ known: false, lastActivityAt: null });
      return recognizeFromBrowserLookup(() => runSteps({ carrier: 'cdek', budgetMs: context?.budgetMs ?? 20_000, signal: context?.signal,
        recorder: environment.recorder ?? NOOP_RECORDER }, [
        { id: 'trawl', run: ({ signal, remainingMs }) => tracker.site(order, signal, remainingMs) },
      ]));
    },
  };
};
