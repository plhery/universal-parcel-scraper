import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { readOpter } from '../cargobus/opter.js';
import { CARRIER, BRINK_TRANSPORT, normalizeBrinkTransportNumber } from './parser.js';

export { BRINK_TRANSPORT, BRINK_TRANSPORT_BASE, normalizeBrinkTransportNumber, parseBrinkTransport } from './parser.js';

const DEFAULT_BUDGET_MS = 15_000;

export class BrinkTransportTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    return readOpter(number, BRINK_TRANSPORT, { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeBrinkTransportNumber(raw);
    // A lookup that fails to reach the server, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new BrinkTransportTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeBrinkTransportNumber(number))),
  };
};
