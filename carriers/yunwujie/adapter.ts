import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizeYunwujieNumber, parseYunwujieOrder, parseYunwujieParcel, PROVIDER, YUNWUJIE_MAX_BYTES } from './parser.js';

export { normalizeYunwujieNumber, parseYunwujieOrder, parseYunwujieParcel } from './parser.js';

const API = 'https://customerapi.yunwuj.com';
const PAGE = 'https://www.yunwuj.com/';
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;

/**
 * The freight tab's lookup for one order number. Type 1 is the order number; the page's other types, its own
 * number and the FBA shipment id, match parts of numbers, so they are never asked.
 */
export function yunwujieOrderUrl(number: string): string {
  return `${API}/tracking/getTrackInfo?${new URLSearchParams({ orderNumber: number, type: '1', status: '1' })}`;
}

/** The small-parcel tab's lookup for one tracking number. */
export function yunwujieParcelUrl(number: string): string {
  return `${API}/sps/order/queryTracksByOrderId?${new URLSearchParams({ trackingNumber: number })}`;
}

export class YunwujieTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async get(url: string, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
    const { response, bytes } = await fetchBounded(url, { method: 'GET', signal,
      headers: { Accept: 'application/json, text/plain, */*', Origin: 'https://www.yunwuj.com', Referer: PAGE,
        'User-Agent': userAgentOf(this.options.userAgent) } },
    { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: YUNWUJIE_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 405, 410] });
    const body = decodeText(bytes, 'utf-8').replace(/^\uFEFF/, '');
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'YUNWUJIE answered with a browser check');
    // An unknown number is HTTP 200 too; anything else is a moved route.
    if (response.status !== 200) throw new TransportError(PROVIDER, 'YUNWUJIE tracking lookup is unavailable', { status: response.status });
    try {
      return JSON.parse(body);
    } catch (cause) {
      throw new SchemaError(PROVIDER, 'YUNWUJIE returned a reply that is not JSON', { cause });
    }
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYunwujieNumber(raw);
    // The freight lookup first; only its no-such-number answer sends the number to the small-parcel lookup, and
    // only both lookups' not-found answers make the number not found.
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const started = Date.now();
      try {
        return parseYunwujieOrder(await this.get(yunwujieOrderUrl(number), signal, timeoutMs / 2), number);
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error;
      }
      const left = timeoutMs - (Date.now() - started);
      return parseYunwujieParcel(await this.get(yunwujieParcelUrl(number), signal, left), number);
    };
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of the budget, so the
    // retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YunwujieTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeYunwujieNumber(number))),
  };
};
