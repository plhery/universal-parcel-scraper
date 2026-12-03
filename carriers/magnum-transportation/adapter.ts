import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { MAGNUM_MAX_BYTES, normalizeMagnumNumber, parseMagnumReply, PROVIDER } from './parser.js';

/** Magnum's quick track, over HTTPS. */
export const PAGE = 'https://cs.magnumlog.com/quick-track.php';
export const LOOKUP = 'https://cs.magnumlog.com/api-quick-track.php';
// The Track Shipment form's default trace type: Magnum's freight bill number.
const TRACE_TYPE = 'BILL_NUMBER';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number asked for as the quick track's script asks: the number and the trace type. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST',
      signal,
      headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest', Origin: 'https://cs.magnumlog.com', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
      body: new URLSearchParams({ refnumber: number, type: TRACE_TYPE }).toString(),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: MAGNUM_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // The route answers every number, an unknown one with an empty bill; a redirect, a refusal or a missing route is a moved or blocked service.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} quick track is unavailable`, { status: response.status });
    return parseMagnumReply(decodeText(bytes, 'utf-8'), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeMagnumNumber(raw);
    // A lookup that fails to reach the quick track, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'magnum-transportation', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'magnum-transportation', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeMagnumNumber(number))),
  };
};
