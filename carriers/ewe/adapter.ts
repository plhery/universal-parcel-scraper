import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { normalizeEweNumber, parseEweLookup, PROVIDER } from './parser.js';
import { getJson } from './reply.js';

/** The lookup the tracking page on www.ewe.com.au makes for the number typed in. */
export const EWE_LOOKUP = 'https://www.epintl.com.au/oms/api/tracking/emetro/';
export const eweLookupUrl = (number: string) => `${EWE_LOOKUP}${encodeURIComponent(number)}`;

export class EweTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  // An unknown number is answered in a 200 reply: a 404 or a redirect is a moved route.
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    return parseEweLookup(await getJson(eweLookupUrl(number), PROVIDER, signal, timeoutMs, this.options), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeEweNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try:
    // the first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'ewe', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new EweTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'ewe', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
