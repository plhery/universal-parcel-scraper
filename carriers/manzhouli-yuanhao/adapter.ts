import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { isoTime } from '../../core/time/index.js';
import { normalizeKingtransNumber, readKingtrans, type KingtransTenant } from '../yinghui/kingtrans.js';
import { cseRow, statusMap, yuanhaoSigner, yuanhaoStage } from './status.js';

/** Manzhouli Yuanhao's tenant of the Kingtrans platform, over HTTPS. */
export const ORIGIN = 'https://yuanhao.kingtrans.cn';

const CSE_ZONE = 'Europe/Moscow';
const CSE_PAGE = /^https?:\/\/(?:www\.|lk\.)?cse\.ru(?:\/|$)/i;

/**
 * What the record says beyond its rows: CSE delivers when the record's `trackurl` is CSE's site, under
 * Yuanhao's number, and the delivery's row names who took the parcel.
 */
function readTrack(result: CarrierResult, attribute: (name: string) => string): CarrierResult {
  // CSE writes its scans in China on Moscow's clock: they stand five hours before Yuanhao's rows of the same minute. Its
  // rows in Russia name no office, so they are read on Moscow's too, not on China's.
  const events = result.events?.map((event): CarrierEvent => {
    const time = cseRow(event.description ?? '') ? isoTime(event.local_time!, CSE_ZONE) : null;
    return time ? { ...event, time: time.iso, time_zone: CSE_ZONE, time_zone_basis: 'carrier' } : event;
  });
  const signer = result.current_stage === 'delivered'
    ? result.events?.map((event) => yuanhaoSigner(event.description ?? '')).find(Boolean) : undefined;
  return {
    ...result,
    ...(events ? { events, last_update: events[0]?.time ?? null } : {}),
    ...(CSE_PAGE.test(attribute('trackurl')) ? { delivery_carrier: 'cse-russia' } : {}),
    ...(signer ? { signed_by: signer } : {}),
  };
}

export const TENANT: KingtransTenant = { carrier: 'manzhouli-yuanhao', provider: 'Manzhouli Yuanhao', origin: ORIGIN,
  stage: yuanhaoStage, statusMap, track: readTrack };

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
    id: 'manzhouli-yuanhao', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalize(number))),
  };
};
