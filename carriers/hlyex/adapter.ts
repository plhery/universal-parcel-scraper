import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { CARRIER, HLYEX_MAX_BYTES, hlyexJson, normalizeHlyexNumber, parseHlyex, PROVIDER } from './parser.js';

export { hlyexText, normalizeHlyexNumber, parseHlyex } from './parser.js';

/** The service the site's 货件跟踪 page asks with the waybill. */
export const HLYEX_TRACK = 'https://dmcapi.hlyex.net/api/Logistics/getByAwbno';
const REDIRECTS = [301, 302, 303, 307, 308];
const GONE = [404, 410];

/** The service's address for one waybill, as the page asks it. */
export const hlyexLookupUrl = (number: string): string => `${HLYEX_TRACK}?${new URLSearchParams({ Awbno: number })}`;

export class HlyexTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    // The number alone, with no token, cookie or account; the page posts an empty object.
    const { response, bytes } = await fetchBounded(hlyexLookupUrl(number), { method: 'POST', signal, headers: {
      Accept: 'application/json', 'Content-Type': 'application/json;charset=UTF-8', 'User-Agent': userAgentOf(this.options.userAgent),
    }, body: '{}' }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: HLYEX_MAX_BYTES,
      timeoutMs: Math.max(1, Math.floor(timeoutMs)), redirect: 'manual', allowHttpStatuses: [...REDIRECTS, ...GONE, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
    // An unknown number is HTTP 200 too; a redirect or a missing route is a moved service.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking service is unavailable`, { status: response.status });
    return parseHlyex(hlyexJson(decodeText(bytes)), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeHlyexNumber(raw);
    // A request that fails to reach the service, or hangs, gets one more try:
    // the first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HlyexTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeHlyexNumber(number))),
  };
};
