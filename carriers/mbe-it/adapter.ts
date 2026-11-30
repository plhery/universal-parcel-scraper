import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { normalizeMbeCode, parseMbeHub, readMbeHub } from './hub.js';

export const PROVIDER = 'mbe-it';
const NAME = 'MBE Italy';

/** An MBE Italy shipment or package code, with its hyphens. */
export const normalizeMbeItNumber = (raw: string): string => normalizeMbeCode(raw, 'IT', PROVIDER, NAME);

/** The hub's reply for one MBE Italy code, as the adapter reads it. */
export const parseMbeIt = (payload: unknown, raw: string): CarrierResult => parseMbeHub(payload, normalizeMbeItNumber(raw), PROVIDER, NAME);

export class MbeItTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const code = normalizeMbeItNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => parseMbeHub(
      await readMbeHub(code, 'IT', { provider: PROVIDER, name: NAME, signal, timeoutMs, fetcher: this.options.fetcher, userAgent: this.options.userAgent }),
      code, PROVIDER, NAME);
    // A read that fails to reach the hub, or hangs, gets one more: the first gets half of the budget.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new MbeItTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
