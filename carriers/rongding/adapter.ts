import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { pastRtb56Busy, RTB56_REDIRECTS, rtb56Json, rtb56LookupUrl } from '../yypost/rtb56.js';
import { CARRIER, normalizeRongdingNumber, parseRongding, PROVIDER, RONGDING_MAX_BYTES } from './parser.js';

/** The rtb56 tenant whose tracking page Rongding's site links to; it answers plain HTTP only. */
export const RONGDING_API = 'http://xygyl.rtb56.com/webservice/Service.ashx';
/** The JSONP callback the adapter names. */
export const RONGDING_CALLBACK = 'rongdingTrack';

/** The platform's request for one number. */
export function rongdingLookupUrl(number: string): string {
  return rtb56LookupUrl(RONGDING_API, RONGDING_CALLBACK, number);
}

export class RongdingTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeRongdingNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      // The number alone, with no session, token or account. The tenant answers a bare null to any Referer.
      const { response, bytes } = await fetchBounded(rongdingLookupUrl(number), { method: 'GET', signal, headers: {
        Accept: 'text/javascript, application/javascript, */*; q=0.01', 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: RONGDING_MAX_BYTES,
        timeoutMs: Math.max(1, Math.floor(timeoutMs)), redirect: 'manual', allowHttpStatuses: [...RTB56_REDIRECTS, 404, 410] });
      // An unknown number is HTTP 200 too; anything else is a moved route.
      if (response.status !== 200) throw new TransportError(PROVIDER, 'Rongding tracking lookup is unavailable', { status: response.status });
      return parseRongding(rtb56Json(decodeText(bytes), RONGDING_CALLBACK, PROVIDER), number);
    };
    // The tenant is often busy for a moment, and is asked again. A request that fails to reach the
    // site, or hangs, gets one more try: the first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: (step) => pastRtb56Busy(step, (timeoutMs) => read(step.signal, timeoutMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new RongdingTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeRongdingNumber(number))),
  };
};
