import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ARX_MAX_BYTES, normalizeArxNumber, parseArx, PROVIDER } from './parser.js';

export { normalizeArxNumber, parseArx } from './parser.js';

const SITE = 'https://arxp.com.au';
/** Where the tracking form on ARX's front page sends its numbers. */
export const ARX_LOOKUP = `${SITE}/v1/jpd/api/arx/trackParcels`;
const DEFAULT_BUDGET_MS = 15_000;

export class ArxTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeArxNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(ARX_LOOKUP, { method: 'PUT', signal, body: JSON.stringify([number]), headers: {
        Accept: 'application/json', 'Content-Type': 'application/json', Origin: SITE, Referer: `${SITE}/`, 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, timeoutMs, maxBytes: ARX_MAX_BYTES, fetcher: this.options.fetcher, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, 'Australian Regional Xpress refused its guest request', { status: response.status });
      if (response.status !== 200) throw new TransportError(PROVIDER, 'Australian Regional Xpress\'s tracker moved', { status: response.status });
      return parseArx(decodeText(bytes, 'utf-8'), number);
    };
    // The request only reads, whatever its method, so one that did not reach the site is sent once more.
    return runSteps({ carrier: 'australian-regional-xpress', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ArxTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'australian-regional-xpress', recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context) };
};
