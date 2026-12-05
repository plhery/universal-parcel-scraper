import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeXportelNumber, parseXportelReply, PROVIDER, readXportelError, XPORTEL_MAX_BYTES } from './parser.js';

export { normalizeXportelNumber, parseXportelReply } from './parser.js';

/** The tracking page, sent as the origin and referrer. */
export const XPORTEL_PAGE = 'https://tracking.xportel.com/';
/** Where the page asks for one order. */
export const xportelLookup = (number: string) => `https://api.xportel.com/api/external/order-tracking/order-number/${number}`;
const DEFAULT_BUDGET_MS = 15_000;

export class XportelTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeXportelNumber(raw);
    return runSteps({ carrier: 'xportel', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const { response, bytes } = await fetchBounded(xportelLookup(number), { signal,
        headers: { Accept: 'application/json, text/plain, */*', Origin: XPORTEL_PAGE.slice(0, -1), Referer: XPORTEL_PAGE,
          'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, timeoutMs: remainingMs, maxBytes: XPORTEL_MAX_BYTES, fetcher: this.options.fetcher, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 410, 429, 500] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
      // The API answers an order it does not hold with HTTP 404 and an error, and its own failures with HTTP 500.
      if (response.status === 404 || response.status === 500) readXportelError(decodeText(bytes, 'utf-8'), response.status);
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker moved`, { status: response.status });
      return parseXportelReply(decodeText(bytes, 'utf-8'), number);
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new XportelTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'xportel', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
