import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizeTengxinNumber, parseTengxin, PROVIDER, TENGXIN_MAX_BYTES } from './parser.js';

export { normalizeTengxinNumber, parseTengxin } from './parser.js';

/** The lookup TENGXIN's tracking page posts its numbers to, without a session or account. */
export const TENGXIN_API = 'https://interface.txfba.com/bussOrderTrack/getOrderTrackDetailList';
const PAGE = 'https://txfba.com/track/';
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;

/** The page's request body for one number. */
export function tengxinBody(number: string): string {
  return JSON.stringify({ billNoList: [number] });
}

export class TengxinTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeTengxinNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      // The gateway routes the request by the `ownersystem` header the page's client adds to every call; without
      // it the route answers HTTP 404.
      const { response, bytes } = await fetchBounded(TENGXIN_API, { method: 'POST', signal, body: tengxinBody(number),
        headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', ownersystem: 'EMPLOYEE_TERMINAL',
          Origin: 'https://txfba.com', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: TENGXIN_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 405, 410] });
      const body = decodeText(bytes, 'utf-8').replace(/^\uFEFF/, '');
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'TENGXIN answered with a browser check');
      // An unknown number is HTTP 200 too; anything else is a moved route.
      if (response.status !== 200) throw new TransportError(PROVIDER, 'TENGXIN tracking lookup is unavailable', { status: response.status });
      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch (cause) {
        throw new SchemaError(PROVIDER, 'TENGXIN returned a reply that is not JSON', { cause });
      }
      return parseTengxin(payload, number);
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
  const tracker = new TengxinTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeTengxinNumber(number))),
  };
};
