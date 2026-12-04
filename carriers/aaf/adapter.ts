import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { AAF_MAX_BYTES, CARRIER, normalizeAafNumber, parseAaf, PROVIDER } from './parser.js';

export { normalizeAafNumber, parseAaf } from './parser.js';

const API = 'https://www.szaaf.com/v1/track/aafOrderTrack/getTrackInfo';
const PAGE = 'https://www.szaaf.com/';
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;

/** The site's tracking box's request for one number, with the flag it sends for the rows customers may see. */
export function aafLookupUrl(number: string): string {
  return `${API}?${new URLSearchParams({ orderNo: number, custVisible: '1' })}`;
}

export class AafTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAafNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(aafLookupUrl(number), { method: 'GET', signal,
        headers: { Accept: 'application/json, text/plain, */*', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: AAF_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 405, 410] });
      const body = decodeText(bytes, 'utf-8').replace(/^\uFEFF/, '');
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'AAF answered with a browser check');
      // An unknown number is HTTP 200 too; anything else is a moved route.
      if (response.status !== 200) throw new TransportError(PROVIDER, 'AAF tracking lookup is unavailable', { status: response.status });
      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch (cause) {
        throw new SchemaError(PROVIDER, 'AAF returned a reply that is not JSON', { cause });
      }
      return parseAaf(payload, number);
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
  const tracker = new AafTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeAafNumber(number))),
  };
};
