import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizeYxlNumber, parseYxl, PROVIDER, YXL_MAX_BYTES } from './parser.js';

export { normalizeYxlNumber, parseYxl } from './parser.js';

/** The lookup the tracking page at www.yxlg.com/track.html asks. */
export const YXL_LOOKUP = 'https://tms.yxlg.com/ord/order/guest/pod';
// The firm's code on its order system, which the tracking page sends with every lookup.
export const YXL_COMPANY = '80300';
const PAGE = 'https://www.yxlg.com/track.html';
const CHALLENGE = /acw_sc__v2|aliyun_waf|_waf_|<title>\s*(?:Just a moment|滑动验证)/i;
const DEFAULT_BUDGET_MS = 20_000;

export class YxlTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(YXL_LOOKUP, {
      method: 'POST', signal, body: JSON.stringify({ company: YXL_COMPANY, trackNoList: [number] }),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: 'https://www.yxlg.com', Referer: PAGE,
        'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: CARRIER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: YXL_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 405] });
    const body = decodeText(bytes, 'utf-8');
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    // A redirect or a missing route is a moved lookup, not a missing shipment.
    if (response.status !== 200) throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
    let payload: unknown;
    try {
      payload = JSON.parse(body.replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`, { cause: error });
    }
    return parseYxl(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYxlNumber(raw);
    // A read that fails to reach the lookup, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YxlTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeYxlNumber(number))),
  };
};
