import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded } from '../../core/transport/boundedFetch.js';
import { userAgentOf } from '../../core/transport/userAgent.js';
import { CONWEST_MAX_BYTES, normalizeConwestNumber, parseConwestReply, PROVIDER } from './parser.js';

/** The home page, whose tracking box posts to the lookup. */
export const PAGE = 'https://conwest-logistics.com/';
export const LOOKUP = 'https://conwest-logistics.com/u/selectTTrackRecordInfo';
const STATUSES = [301, 302, 303, 307, 308, 403, 404, 405, 410, 429, 500, 502, 503, 504];

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeConwestNumber(raw);
    const userAgent = userAgentOf(this.options.userAgent);

    /** The number asked alone, as the tracking box posts it, without a session. */
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(LOOKUP, {
        method: 'POST',
        signal,
        headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/json;charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest', Referer: PAGE, 'User-Agent': userAgent },
        body: JSON.stringify({ id: number }),
      }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: CONWEST_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: STATUSES });
      signal.throwIfAborted();
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if (response.status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the lookup`, { status: 403 });
      // The lookup answers with 200, a number it holds nothing for included; anything else is a tracker out of service.
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
      return parseConwestReply(decodeText(bytes, 'utf-8'), number);
    };

    return runSteps({ carrier: 'conwest-logistics', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'conwest-logistics', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeConwestNumber(number))),
  };
};
