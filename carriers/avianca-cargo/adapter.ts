import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { AVIANCA_MAX_BYTES, normalizeAviancaWaybill, parseAviancaReply, PROVIDER } from './parser.js';

/** The lookup of Avianca Cargo's e-Tracking page, followed by the waybill. */
export const LOOKUP = 'https://cargoapps.aviancacargo.com/ppq/GetTrackingAwb?guideNumber=';
export const PAGE = 'https://cargoapps.aviancacargo.com/';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}${number}`, { signal,
      headers: { Accept: 'application/json, text/plain, */*', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: AVIANCA_MAX_BYTES, timeoutMs, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 403, 429, 500] });
    const { status } = response;
    if (status === 429) throw new RateLimitedError(PROVIDER, undefined, undefined, { status });
    if (status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the client`, { status });
    if (status !== 200 && status !== 500) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
    try {
      return parseAviancaReply(decodeText(bytes, 'utf-8'), number);
    } catch (error) {
      // The lookup's own refusal of a waybill comes with HTTP 500; any other body under it is a failed server.
      if (status === 500 && error instanceof SchemaError) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
      throw error;
    }
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAviancaWaybill(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'avianca-cargo', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'avianca-cargo', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeAviancaWaybill(number))),
  };
};
