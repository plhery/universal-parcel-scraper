import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeSuningNumber, parseSuningReply, PROVIDER, SUNING_MAX_BYTES } from './parser.js';

export { normalizeSuningNumber, parseSuningReply, suningWording } from './parser.js';
export { suningStage } from './status.js';

/** The waybill query page, and the lookup it opens each waybill's rows with. */
export const SUNING_PAGE = 'https://wuliu.suning.com/home/toLogisticsDetail.htm';
export const SUNING_LOOKUP = 'https://wuliu.suning.com/home/queryLogisticsDetail.htm';

/** One lookup as the page makes it, without a session. Only HTTP 200 is an answer. */
async function readSuning(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(SUNING_LOOKUP, {
    method: 'POST', signal, body: new URLSearchParams({ expressNo: number }).toString(),
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Accept-Language': 'zh-CN,zh;q=0.9',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Origin: 'https://wuliu.suning.com', Referer: SUNING_PAGE,
      'User-Agent': userAgentOf(options.userAgent), 'X-Requested-With': 'XMLHttpRequest' },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: SUNING_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} lookup is unavailable`, { status: response.status });
  return parseSuningReply(decodeText(bytes, 'utf-8'), number);
}

export class SuningTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSuningNumber(raw);
    const options = { fetcher: this.options.fetcher, userAgent: this.options.userAgent };
    const read = (signal: AbortSignal, timeoutMs: number) => readSuning(number, options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'suning-logistics', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SuningTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'suning-logistics', recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context) };
};
