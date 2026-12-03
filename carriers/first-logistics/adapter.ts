import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { FIRST_LOGISTICS_MAX_BYTES, normalizeFirstLogisticsNumber, parseFirstLogisticsReply, PROVIDER } from './parser.js';

export { normalizeFirstLogisticsNumber, parseFirstLogisticsReply } from './parser.js';

/** The trace page, sent as the referrer. */
export const FIRST_LOGISTICS_PAGE = 'https://www.firstlogistics.co.id/trace/';
/** Where the trace page asks for one number. */
export const firstLogisticsLookup = (number: string) => `https://www.firstlogistics.co.id/fprocess/trace.php?trc=${encodeURIComponent(number)}`;
const DEFAULT_BUDGET_MS = 15_000;

export class FirstLogisticsTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeFirstLogisticsNumber(raw);
    return runSteps({ carrier: 'first-logistics', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const { response, bytes } = await fetchBounded(firstLogisticsLookup(number), { signal, headers: {
        Accept: 'application/json, text/javascript, */*; q=0.01', Referer: FIRST_LOGISTICS_PAGE, 'X-Requested-With': 'XMLHttpRequest',
        'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, timeoutMs: remainingMs, maxBytes: FIRST_LOGISTICS_MAX_BYTES, fetcher: this.options.fetcher, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 410, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} trace endpoint moved`, { status: response.status });
      return parseFirstLogisticsReply(decodeText(bytes, 'utf-8'), number);
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new FirstLogisticsTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'first-logistics', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
