import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { isoTime } from '../../core/time/index.js';
import { normalizeKingtransNumber, readKingtrans, type KingtransTenant } from '../yinghui/kingtrans.js';
import { longmaoStage, statusMap } from './status.js';

/** Longmao International's tenant of the Kingtrans platform, which answers over plain HTTP only. */
export const ORIGIN = 'http://159.75.54.38:8888';

// NZ Post's records of the parcel's data on the line to New Zealand, relayed without a place on NZ Post's clock: read
// on China's, the number's allocation would come hours before the UBI facility scan it follows by seconds.
const NZ_POST_RECORDS: ReadonlySet<string> = new Set(['tracking number allocated to parcel', 'delivery instructions added']);
const NZ_ZONE = 'Pacific/Auckland';

/** The record with NZ Post's placeless rows dated on New Zealand's clock; the other rows keep their wall clocks alone. */
export function datePartnerClocks(result: CarrierResult): CarrierResult {
  if (result.destination_country !== 'NZ' || !result.events) return result;
  const events = result.events.map((event): CarrierEvent => {
    const { local_time } = event;
    if (!local_time || event.location || !NZ_POST_RECORDS.has(normalizeStatusWording(event.description ?? ''))) return event;
    const time = isoTime(local_time, NZ_ZONE)?.iso;
    return time ? { local_time, time, ...event, time_zone: NZ_ZONE, time_zone_basis: 'carrier' } : event;
  });
  const dated: CarrierResult = { ...result, events };
  if (events[0]?.time) {
    dated.last_update = events[0].time;
    delete dated.last_update_local;
  }
  return dated;
}

export const TENANT: KingtransTenant = {
  carrier: 'longmao-international', provider: 'Longmao International', origin: ORIGIN, stage: longmaoStage, statusMap,
  track: datePartnerClocks,
};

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
    id: 'longmao-international', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalize(number))),
  };
};
