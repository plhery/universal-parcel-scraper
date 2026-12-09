import { recognizeFromLookup, type AdapterFactory, type Recognition, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded } from '../../core/transport/boundedFetch.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { userAgentOf } from '../../core/transport/userAgent.js';
import { normalizeVdtrackNumber, parseVdtrack, PROVIDER, VDTRACK_MAX_BYTES, vdtrackUrl } from './parser.js';

export { normalizeVdtrackNumber, parseVdtrack, vdtrackUrl } from './parser.js';

const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 15_000;

export class VdtrackTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; userAgent?: string; recorder?: StepRecorder } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const url = vdtrackUrl(number);
    const { response, bytes } = await fetchBounded(url, { signal,
      headers: { Accept: 'text/html', 'Accept-Language': 'en-US', 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      maxBytes: VDTRACK_MAX_BYTES, redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 429] });
    signal.throwIfAborted();
    if (response.status === 403 || response.headers.get('cf-mitigated') === 'challenge') {
      throw new ChallengeError(PROVIDER, 'VDtrack refused the lookup', { status: response.status });
    }
    if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')), 'VDtrack is limiting lookups', { status: 429 });
    // An unknown number is a page with HTTP 200; a redirect or a missing route is not an answer about the parcel.
    if (response.status !== 200) throw new TransportError(PROVIDER, 'VDtrack tracking is unavailable', { status: response.status });
    const type = response.headers.get('content-type') ?? '';
    if (type && !/text\/html/i.test(type)) throw new SchemaError(PROVIDER, 'VDtrack returned no tracking page');
    return parseVdtrack(decodeText(bytes), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeVdtrackNumber(raw);
    // A read that fails to reach the site, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: 'vdtrack', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }

  recognize(number: string, context: TrackingContext = {}): Promise<Recognition> {
    return recognizeFromLookup(() => this.fetch(number, context), () => /^VD\d{12}$/.test(number));
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new VdtrackTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent, recorder: environment.recorder });
  return { id: 'vdtrack', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context) };
};
