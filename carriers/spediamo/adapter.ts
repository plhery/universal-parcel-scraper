import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { spediamoRequestCode } from './number.js';
import { parseSpediamoReply, PROVIDER, SPEDIAMO_MAX_BYTES, spediamoRefusal } from './parser.js';

/** Spediamo's tracker, over HTTPS. */
export const PAGE = 'https://spediamo.it/ext/tracking';
export const LOOKUP = 'https://api.spediamo.it/v1/shipments/tracking';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The code alone, hyphenated, as the tracking page asks. */
  private async read(code: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}?code=${encodeURIComponent(code)}`, {
      signal,
      headers: { Accept: 'application/json, text/plain, */*', Origin: 'https://spediamo.it', Referer: `${PAGE}?code=${encodeURIComponent(code)}`,
        'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: SPEDIAMO_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    if (response.status !== 200) throw spediamoRefusal(response.status, decodeText(bytes, 'utf-8'));
    return parseSpediamoReply(decodeText(bytes, 'utf-8'), code);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const code = spediamoRequestCode(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'spediamo', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(code, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(code, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'spediamo', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => spediamoRequestCode(number))),
  };
};
