import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { normalizeKingtransNumber, readKingtrans, type KingtransTenant } from '../yinghui/kingtrans.js';

/** SJX International Logistics's tenant of the Kingtrans platform. */
export const ORIGIN = 'https://sjx.kingtrans.cn';

/**
 * The carrier has no wordings of its own: a row is staged by the shared wording rules, and one they do not read has
 * no stage.
 */
const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };
// A row opens with its day, "9月20日：货物已签收", which the wording rules do not read past.
const DAY = /^\d{1,2}月\d{1,2}日[:：]\s*/u;
function stage(description: string): ClassifiedWording | null {
  const worded = classifyWording(description.replace(DAY, ''), 'in_transit');
  return worded.source !== 'none' ? worded : null;
}

export const TENANT: KingtransTenant = { carrier: 'sjx-express', provider: 'SJX International Logistics', origin: ORIGIN, stage, statusMap };

const normalize = (raw: string): string => normalizeKingtransNumber(raw, TENANT.provider);

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    return readKingtrans(number, TENANT, { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalize(raw);
    // A lookup that fails to reach the server, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: TENANT.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'sjx-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalize(number))),
  };
};
