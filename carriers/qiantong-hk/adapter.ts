import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizeQiantongNumber, parseQiantong, PROVIDER, QIANTONG_MAX_BYTES } from './parser.js';

export { normalizeQiantongNumber, parseQiantong } from './parser.js';

/** The lookup the tracking page at chintongex.com/#/track asks. */
export const QIANTONG_LOOKUP = 'https://chintongex.com/api/mer/goodsInfo/trackingNumber';
const PAGE = 'https://chintongex.com/';
const CHALLENGE = /acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*Just a moment/i;
const DEFAULT_BUDGET_MS = 20_000;

/** The page's request for one number, in `trackingNumber`. */
export const qiantongLookupUrl = (number: string): string => `${QIANTONG_LOOKUP}?${new URLSearchParams({ trackingNumber: number })}`;

export class QiantongTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(qiantongLookupUrl(number), {
      signal, headers: { Accept: 'application/json, text/plain, */*', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: CARRIER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: QIANTONG_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 405] });
    const body = decodeText(bytes, 'utf-8');
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    // A redirect or a missing route is a moved lookup, not a missing waybill.
    if (response.status !== 200) throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
    let payload: unknown;
    try {
      payload = JSON.parse(body.replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`, { cause: error });
    }
    return parseQiantong(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeQiantongNumber(raw);
    // A read that fails to reach the lookup, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new QiantongTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeQiantongNumber(number))),
  };
};
