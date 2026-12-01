import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { normalizeNextSlsNumber, readNextSls, type NextSlsTenant } from '../hosto/nextsls.js';

/** NextSLS's shared trace tracker, over HTTPS, and Zhongmao International Supply Chain's id there. */
export const ORIGIN = 'https://tracking.nextsls.com';
export const APP = '5fd88fa03aff97030609bfea';

/**
 * No Zhongmao International Supply Chain row has been seen, so the carrier has no wordings of its own: a row is staged by the
 * shared wording rules, and one they do not read has no stage.
 */
const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };
function stage(description: string): ClassifiedWording | null {
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}

export const TENANT: NextSlsTenant = { carrier: 'zhongmao-supply-chain', provider: 'Zhongmao International Supply Chain', origin: ORIGIN, app: APP, stage, statusMap };

const normalize = (raw: string): string => normalizeNextSlsNumber(raw, TENANT.provider);

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    return readNextSls(number, TENANT, { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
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
    id: 'zhongmao-supply-chain', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalize(number))),
  };
};
