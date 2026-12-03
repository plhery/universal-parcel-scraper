import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ESPOIRER_MAX_BYTES, normalizeEspoirerNumber, parseEspoirerReply, PROVIDER } from './parser.js';

export { normalizeEspoirerNumber, parseEspoirerReply } from './parser.js';

/** ESPOIRER's tracking page, and the service its script posts numbers to. */
export const PAGE = 'https://www.console.espoirer.com/express-tracking';
export const LOOKUP = 'https://www.console.espoirer.com/prod/other/status';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number asked for alone, as the page posts its list. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST',
      signal,
      headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', Origin: 'https://www.console.espoirer.com',
        Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
      body: JSON.stringify({ hawbNoList: [number] }),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: ESPOIRER_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // The service answers every number, an unknown one with no record; a redirect, a refusal or a missing route is a moved service.
    if (response.status !== 200) throw new TransportError(PROVIDER, 'ESPOIRER tracking is unavailable', { status: response.status });
    if (!/\bjson\b/i.test(response.headers.get('content-type') ?? '')) throw new SchemaError(PROVIDER, 'ESPOIRER answered with a page instead of its tracking reply');
    return parseEspoirerReply(decodeText(bytes, 'utf-8'), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeEspoirerNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeEspoirerNumber(number))),
  };
};
