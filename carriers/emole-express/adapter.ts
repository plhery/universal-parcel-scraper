import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded } from '../../core/transport/boundedFetch.js';
import { userAgentOf } from '../../core/transport/userAgent.js';
import { EMOLE_MAX_BYTES, emoleRefusal, normalizeEmoleNumber, parseEmoleReply, PROVIDER } from './parser.js';

/** The tracking page and the lookup its script reads. */
export const PAGE = 'https://www.emole-express.com/en/tracking';
export const LOOKUP = 'https://www.emole-express.com/api/tracking';
const STATUSES = [301, 302, 303, 307, 308, 400, 403, 404, 405, 410, 429, 500, 502, 503, 504];

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeEmoleNumber(raw);
    const userAgent = userAgentOf(this.options.userAgent);
    // The page asks in its own language; English scans are the ones the shared wording rules read best.
    const url = `${LOOKUP}?${new URLSearchParams({ number, locale: 'en' }).toString()}`;

    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(url, { method: 'GET', signal,
        headers: { Accept: 'application/json', Referer: PAGE, 'User-Agent': userAgent } },
      { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: EMOLE_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: STATUSES });
      signal.throwIfAborted();
      const text = decodeText(bytes, 'utf-8');
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if (response.status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the lookup`, { status: 403 });
      // The page reads HTTP 404 with code NOT_FOUND as an unknown number, and the error another refusal carries.
      if (response.status === 404 || response.status === 400) throw emoleRefusal(text);
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
      return parseEmoleReply(text, number);
    };

    return runSteps({ carrier: 'emole-express', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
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
    id: 'emole-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeEmoleNumber(number))),
  };
};
