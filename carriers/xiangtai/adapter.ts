import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import { normalizeStatusWording, statusGapNote } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { normalizeNextSlsNumber, readNextSls, type NextSlsTenant } from '../hosto/nextsls.js';
import { statusMap, xiangtaiStage } from './status.js';

/** Xiangtai International Freight's tenant of the NextSLS platform, over HTTPS. */
export const ORIGIN = 'https://gzxtgs.nextsls.com';

/** A row staged by Xiangtai International Freight's own steps, else by the shared wording rules. A step that moves nothing has no stage. */
function stage(description: string): ClassifiedWording | null {
  const mapped = xiangtaiStage(description);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (statusGapNote(statusMap, null, normalizeStatusWording(description))) return null;
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}

export const TENANT: NextSlsTenant = { carrier: 'xiangtai', provider: 'Xiangtai International Freight', origin: ORIGIN, stage, statusMap };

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
    id: 'xiangtai', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalize(number))),
  };
};
