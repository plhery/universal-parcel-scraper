import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeTapCargoNumber, parseTapCargoReply, PROVIDER, TAP_CARGO_MAX_BYTES } from './parser.js';

/** TAP Air Cargo's e-Tracking, over HTTPS. */
export const PAGE = 'https://www.tapcargo.com/en';
export const LOOKUP = 'https://www.tapcargo.com/api/cargo/cargo-flight-list?functionName=retrieveCargoETracking';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The waybill as the tracking page posts it: the prefix and the serial, without a hyphen. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST',
      signal,
      headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json',
        Origin: 'https://www.tapcargo.com', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
      body: JSON.stringify({ AirwayBillNumber: number }),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: TAP_CARGO_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    if (response.status === 400) {
      // An unknown waybill gets HTTP 400 with the cargo system's message naming it; any other 400 is a refusal.
      try {
        parseTapCargoReply(decodeText(bytes, 'utf-8'), number);
      } catch (error) {
        if (error instanceof NotFoundError) throw error;
      }
      throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`, { status: 400 });
    }
    // A redirect, a refusal, a block page or a missing route is an unavailable tracker.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parseTapCargoReply(decodeText(bytes, 'utf-8'), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeTapCargoNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'tap-cargo', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'tap-cargo', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeTapCargoNumber(number))),
  };
};
