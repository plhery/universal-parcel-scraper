import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizeYdkjNumber, parseYdkj, PROVIDER, YDKJ_MAX_BYTES } from './parser.js';

export { normalizeYdkjNumber, parseYdkj } from './parser.js';

/** The lookup YDKJ's home page posts its tracking box to, served over plain HTTP only, without a session or account. */
export const YDKJ_API = 'http://www.fba11.com/api/site';
const PAGE = 'http://www.fba11.com/';
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;

/** The page's form for one number. */
export function ydkjForm(number: string): URLSearchParams {
  return new URLSearchParams({ order: number });
}

export class YdkjTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYdkjNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      // The site answers HTTP 500 to the wildcard language Node's fetch sends by default, so a browser's is sent.
      const { response, bytes } = await fetchBounded(YDKJ_API, { method: 'POST', signal, body: ydkjForm(number).toString(),
        headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: YDKJ_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 405, 410] });
      const body = decodeText(bytes, 'utf-8').replace(/^\uFEFF/, '');
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'YDKJ answered with a browser check');
      // An unknown number is HTTP 200 too; anything else is a moved route.
      if (response.status !== 200) throw new TransportError(PROVIDER, 'YDKJ tracking lookup is unavailable', { status: response.status });
      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch (cause) {
        throw new SchemaError(PROVIDER, 'YDKJ returned a reply that is not JSON', { cause });
      }
      return parseYdkj(payload, number);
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
  const tracker = new YdkjTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeYdkjNumber(number))),
  };
};
