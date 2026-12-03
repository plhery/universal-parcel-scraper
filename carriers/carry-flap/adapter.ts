import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRY_FLAP_MAX_BYTES, normalizeCarryFlapNumber, parseCarryFlapReply, PROVIDER } from './parser.js';

export { normalizeCarryFlapNumber, parseCarryFlapReply } from './parser.js';

/** CARRY FLAP's tracker, and the service its script asks: the page's host with `api` for `tracking`, under `/v3`. */
export const PAGE = 'https://tracking.carry-flap.com/';
export const LOOKUP = 'https://api.carry-flap.com/v3/historyStatusInfo/getDataList';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number asked for alone, as `invoiceNumbers`, which the page fills with its comma-separated list. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}?invoiceNumbers=${encodeURIComponent(number)}`, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json, text/plain, */*', Origin: 'https://tracking.carry-flap.com', Referer: PAGE,
        'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: CARRY_FLAP_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // The service answers every number, an unknown one without statuses; a redirect, a refusal or a missing route is a moved service.
    if (response.status !== 200) throw new TransportError(PROVIDER, 'CARRY FLAP tracking is unavailable', { status: response.status });
    if (!/\bjson\b/i.test(response.headers.get('content-type') ?? '')) throw new SchemaError(PROVIDER, 'CARRY FLAP answered with a page instead of its tracking reply');
    return parseCarryFlapReply(decodeText(bytes, 'utf-8'), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCarryFlapNumber(raw);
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
      () => accepted(() => normalizeCarryFlapNumber(number))),
  };
};
