import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeUnitradeNumber, parseUnitrade, PROVIDER, UNITRADE_MAX_BYTES, unitradeQuery } from './parser.js';

export { normalizeUnitradeNumber, parseUnitrade, unitradeQuery } from './parser.js';

/** The UNI DIGITAL LOGISTICS tracking page, and the lookup its script asks. */
export const UNITRADE_PAGE = 'https://unitrade.youtrack.info/';
export const UNITRADE_LOOKUP = 'https://api.unitrade.space/v1/public/track-events';
const REDIRECTS = [301, 302, 303, 307, 308];

export class UnitradeTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${UNITRADE_LOOKUP}?${unitradeQuery(number)}`, { signal, headers: {
      Accept: 'application/json', Origin: 'https://unitrade.youtrack.info', Referer: UNITRADE_PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs, maxBytes: UNITRADE_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 400] });
    // A redirect is a moved service; a 400 is a query the service refuses, not a missing parcel.
    if (response.status !== 200) throw new TransportError(PROVIDER, 'Unitrade tracking is unavailable', { status: response.status });
    if (!/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
      throw new SchemaError(PROVIDER, 'Unitrade answered with a page instead of its tracking reply');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(decodeText(bytes, 'utf-8'));
    } catch (error) {
      throw new SchemaError(PROVIDER, 'Unitrade returned a reply that is not JSON', { cause: error });
    }
    return parseUnitrade(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeUnitradeNumber(raw);
    // A read that fails to reach the tracker, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new UnitradeTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
