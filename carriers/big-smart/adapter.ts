import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { BIG_SMART_MAX_BYTES, normalizeBigSmartNumber, parseBigSmartReply, PROVIDER } from './parser.js';

export const PAGE = 'https://bigsmart.mx/en/tracking/';
export const API = 'https://api.bigsmart.mx/api/web-tracking/';
// The message of the tracker's 404 for a number it does not hold.
const MISSING = /^No se encontr|not found/i;

/** The message of a JSON error reply, or nothing. */
function errorMessage(body: string): string {
  try {
    const payload: unknown = JSON.parse(body);
    return typeof payload === 'object' && payload !== null && typeof (payload as { message?: unknown }).message === 'string'
      ? (payload as { message: string }).message : '';
  } catch {
    return '';
  }
}

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number asked for as the tracking page asks: no account, key or cookie. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${API}${encodeURIComponent(number)}?language=en`,
      { signal, headers: { Accept: 'application/json', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: BIG_SMART_MAX_BYTES, timeoutMs, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    const body = decodeText(bytes, 'utf-8');
    if (response.status === 404) {
      if (MISSING.test(errorMessage(body))) throw new NotFoundError(PROVIDER);
      throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: 404 });
    }
    if (response.status === 401 || response.status === 403) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused guest tracking`);
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parseBigSmartReply(body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeBigSmartNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'big-smart', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'big-smart', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeBigSmartNumber(number))),
  };
};
