import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { trustingIntermediates } from '../../core/transport/intermediates.js';
import { getJson } from '../ewe/reply.js';
import { SECTIGO_DV_R36 } from './certificate.js';
import { normalizeHomexpressNumber, parseHomexpressTrace, PROVIDER } from './parser.js';

/** The lookup the tracking page on www.homexpress.com.au makes for the number typed in. */
export const HOMEXPRESS_TRACE = 'https://www.homexpress.com.au/api/trace/orderRouteV2025';
export const homexpressTraceUrl = (number: string) => `${HOMEXPRESS_TRACE}?${new URLSearchParams({ orderNo: number })}`;
// The tracker sends its certificate without the intermediate, which Node does not fetch itself.
const trusting = trustingIntermediates([SECTIGO_DV_R36]);

export class HomexpressTracker {
  readonly #fetcher: typeof fetch;

  /** The tracker is read trusting the intermediate its certificate needs, over the global fetch or a host's own fetcher. */
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    this.#fetcher = trusting(options.fetcher);
  }

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const payload = await getJson(homexpressTraceUrl(number), PROVIDER, signal, timeoutMs,
      { fetcher: this.#fetcher, userAgent: this.options.userAgent });
    return parseHomexpressTrace(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeHomexpressNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try:
    // the first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'homexpress', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HomexpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'homexpress', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
