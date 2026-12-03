import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { MAIL_EXPRESS_MAX_BYTES, normalizeMailExpressNumber, parseMailExpressReply, PROVIDER, searchForm } from './parser.js';

/** Mail Express's tracking page, in its customer area, over HTTPS. */
export const PAGE = 'https://areaclienti-mailexpress.it/servizi_generici.aspx?a=tracingm';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The page, then its form posted back with the ID, both within `timeoutMs`. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    const headers = { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'it-IT,it;q=0.9', 'User-Agent': userAgentOf(this.options.userAgent) };
    const request = async (init: RequestInit): Promise<string> => {
      signal.throwIfAborted();
      const left = Math.floor(deadline - performance.now());
      if (left <= 0) throw new BudgetExceededError(PROVIDER, timeoutMs);
      const { response, bytes } = await fetchBounded(PAGE, { ...init, signal }, {
        provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: MAIL_EXPRESS_MAX_BYTES, timeoutMs: left, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 503] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      // A redirect, a refusal, a missing page or a server error (a stale form state among them) is no answer about the item.
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
      return decodeText(bytes, 'utf-8');
    };
    const form = searchForm(await request({ method: 'GET', headers }), number);
    const reply = await request({ method: 'POST', body: form.toString(), headers: { ...headers,
      'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://areaclienti-mailexpress.it', Referer: PAGE } });
    return parseMailExpressReply(reply, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeMailExpressNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try with a fresh form: the first gets half of the budget.
    return runSteps({ carrier: 'mail-express-it', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'mail-express-it', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeMailExpressNumber(number))),
  };
};
