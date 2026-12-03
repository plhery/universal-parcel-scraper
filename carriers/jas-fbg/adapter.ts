import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { JAS_FBG_MAX_BYTES, JAS_FBG_TRACKER, jasFbgFormFields, normalizeJasFbgNumber, parseJasFbg, PROVIDER } from './parser.js';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The tracking page's fresh form, then the form posted back with the number, as the page sends it. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    const headers = { Accept: 'text/html', 'Accept-Language': 'pl', 'User-Agent': userAgentOf(this.options.userAgent) };
    const page = async (init: RequestInit) => {
      signal.throwIfAborted();
      const left = Math.floor(deadline - performance.now());
      if (left <= 0) throw new BudgetExceededError(PROVIDER, timeoutMs);
      const { response, bytes } = await fetchBounded(JAS_FBG_TRACKER, { ...init, signal }, {
        provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: JAS_FBG_MAX_BYTES, timeoutMs: left, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 404, 410, 429],
      });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      // A redirect, as to ASP.NET's error page, or a missing page is an unavailable tracker, not a missing parcel.
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
      return decodeText(bytes, 'utf-8');
    };
    const fields = jasFbgFormFields(await page({ method: 'GET', headers }), number);
    const html = await page({ method: 'POST', body: fields.toString(), headers: { ...headers,
      'Content-Type': 'application/x-www-form-urlencoded', Origin: new URL(JAS_FBG_TRACKER).origin, Referer: JAS_FBG_TRACKER } });
    return parseJasFbg(html, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeJasFbgNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'jas-fbg', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'jas-fbg', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeJasFbgNumber(number))),
  };
};
