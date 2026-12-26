import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { normalizeKingtransNumber, readKingtrans, type KingtransTenant } from '../yinghui/kingtrans.js';
import { huiganwuStage, statusMap } from './status.js';

/** Huiganwu Supply Chain's tenant of the Kingtrans platform, which answers over plain HTTP only. */
export const ORIGIN = 'http://fjq.kingtrans.net';

export const TENANT: KingtransTenant = { carrier: 'huiganwu-supply-chain', provider: 'Huiganwu Supply Chain', origin: ORIGIN, stage: huiganwuStage, statusMap };

// The tracker answers a waybill it has at once and takes some twenty seconds to say it has none.
const FIRST_TRY_MS = 30_000;

const normalize = (raw: string): string => normalizeKingtransNumber(raw, TENANT.provider);

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    return readKingtrans(number, TENANT, { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalize(raw);
    // A lookup that fails to reach the server, or hangs, gets one more try with the time left.
    return runSteps({ carrier: TENANT.carrier, budgetMs: context.budgetMs ?? 45_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs, FIRST_TRY_MS)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'huiganwu-supply-chain', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalize(number))),
  };
};
