import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { namesWaybillUnknown, normalizeTransExpressNumber, parseTransExpress, PROVIDER, TRANS_EXPRESS_MAX_BYTES } from './parser.js';

export { normalizeTransExpressNumber, parseTransExpress } from './parser.js';

/** The tracking page, sent as the referrer. */
export const TRANS_EXPRESS_PAGE = 'https://tracking.transexpress.lk/';
/** The page's own proxy to its order service. */
export const TRANS_EXPRESS_LOOKUP = 'https://tracking.transexpress.lk/api/get';
/** The public lookup the page asks through it. */
export const transExpressQuery = (number: string) =>
  JSON.stringify({ url: `/v1/orders/public/track/${encodeURIComponent(number)}`, basePath: 'CORE' });
const DEFAULT_BUDGET_MS = 20_000;

export class TransExpressTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeTransExpressNumber(raw);
    const ask = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(TRANS_EXPRESS_LOOKUP, { method: 'POST', signal, body: transExpressQuery(number),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Referer: TRANS_EXPRESS_PAGE,
          'User-Agent': userAgentOf(this.options.userAgent) } }, { provider: PROVIDER, timeoutMs, maxBytes: TRANS_EXPRESS_MAX_BYTES,
        fetcher: this.options.fetcher, redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
      const body = decodeText(bytes, 'utf-8');
      if (response.status === 400) {
        if (namesWaybillUnknown(body)) throw new NotFoundError(PROVIDER);
        throw new SchemaError(PROVIDER, `${PROVIDER} refused the waybill for another reason`);
      }
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking service moved`, { status: response.status });
      return parseTransExpress(body, number);
    };
    return runSteps({ carrier: 'trans-express-lk', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => ask(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => ask(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TransExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'trans-express-lk', recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context) };
};
