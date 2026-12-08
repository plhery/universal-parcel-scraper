import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeVietAnNumber, parseVietAn, PROVIDER, VIET_AN_MAX_BYTES } from './parser.js';

export { normalizeVietAnNumber, parseVietAn } from './parser.js';

/** The tracking page, which renders an air waybill's result on the server. */
export const VIET_AN_TRACKING = 'https://vietanexpress.com/tracking-2';
const REDIRECTS = [301, 302, 303, 307, 308];

/** The tracking page for one air waybill. */
export const vietAnTrackingUrl = (number: string) => `${VIET_AN_TRACKING}?${new URLSearchParams({ tracking_num: number })}`;

export class VietAnTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeVietAnNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(vietAnTrackingUrl(number), { method: 'GET', signal,
        headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: VIET_AN_MAX_BYTES, redirect: 'manual',
        fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 401, 403, 404, 405, 410, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`, { status: response.status });
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking page moved`, { status: response.status });
      return parseVietAn(decodeText(bytes, 'utf-8'), number);
    };
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of
    // the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'viet-an-express', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new VietAnTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'viet-an-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
