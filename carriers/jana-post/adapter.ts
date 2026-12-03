import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { JANA_POST_MAX_BYTES, normalizeJanaPostNumber, parseJanaPostReply, PROVIDER } from './parser.js';

export { normalizeJanaPostNumber, parseJanaPostReply } from './parser.js';

const ORIGIN = 'https://janapost.kz';
/** The tracking page for one code, sent as the referrer. */
export const janaPostPage = (number: string) => `${ORIGIN}/en/track-order?code=${encodeURIComponent(number)}`;
/** Where the page asks for an order's history. */
export const JANA_POST_LOOKUP = 'https://api2.janapost.kz/service/public/order_history';
/** The page's request: every row of the code's history, newest first. */
export const janaPostRequest = (number: string) => JSON.stringify({ keyWord: '', start: 0, length: -1,
  sort: [{ key: 'createtime', isAsc: 0 }], isSimple: 0, filter: { tracecode: number } });
const DEFAULT_BUDGET_MS = 15_000;

export class JanaPostTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeJanaPostNumber(raw);
    return runSteps({ carrier: 'jana-post', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const { response, bytes } = await fetchBounded(JANA_POST_LOOKUP, { method: 'POST', body: janaPostRequest(number), signal,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', lang: 'en', Origin: ORIGIN, Referer: janaPostPage(number),
          'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, timeoutMs: remainingMs, maxBytes: JANA_POST_MAX_BYTES, fetcher: this.options.fetcher, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 410, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker moved`, { status: response.status });
      return parseJanaPostReply(decodeText(bytes, 'utf-8'), number);
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new JanaPostTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'jana-post', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
