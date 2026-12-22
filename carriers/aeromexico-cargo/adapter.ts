import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { AEROMEXICO_MAX_BYTES, normalizeAeromexicoWaybill, parseAeromexicoReply, PROVIDER } from './parser.js';

/** The service Aeroméxico Cargo's tracking page asks, followed by the prefix, a slash and the serial. */
export const LOOKUP = 'https://serv-amcargo.amsrvc.com/back-office/api/track/v3/';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}${number.replace('-', '/')}`, { signal,
      headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: AEROMEXICO_MAX_BYTES, timeoutMs, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 403, 429, 500] });
    const { status } = response;
    if (status === 429) throw new RateLimitedError(PROVIDER, undefined, undefined, { status });
    if (status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the client`, { status });
    if (status !== 200 && status !== 500) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
    // The service's own refusal of a waybill comes with HTTP 500.
    return parseAeromexicoReply(decodeText(bytes, 'utf-8'), number, { status });
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAeromexicoWaybill(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'aeromexico-cargo', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'aeromexico-cargo', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeAeromexicoWaybill(number))),
  };
};
