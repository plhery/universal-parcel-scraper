import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ARK_MAX_BYTES, normalizeArkNumber, parseArkPage, PROVIDER } from './parser.js';

export { arkWording, normalizeArkNumber, parseArkPage } from './parser.js';
export { arkStage } from './status.js';

/** The order search, over plain HTTP as the site's HTTPS certificate has expired. */
export const ARK_SEARCH = 'http://www.arkexpress.com.au/searchOrder';
export const arkLookup = (number: string) => `${ARK_SEARCH}?${new URLSearchParams({ orderNo: number })}`;

/** One lookup as a tracking link opens it, without a session. Only HTTP 200 is an answer. */
async function readArk(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(arkLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: ARK_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} order search is unavailable`, { status: response.status });
  return parseArkPage(decodeText(bytes, 'utf-8'), number);
}

export class ArkTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeArkNumber(raw);
    const options = { fetcher: this.options.fetcher, userAgent: this.options.userAgent };
    const read = (signal: AbortSignal, timeoutMs: number) => readArk(number, options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'ark-express', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ArkTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'ark-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeArkNumber(number))) };
};
