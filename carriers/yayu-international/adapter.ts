import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeYayuNumber, parseYayuReply, PROVIDER, YAYU_MAX_BYTES } from './parser.js';

export { normalizeYayuNumber, parseYayuReply } from './parser.js';

/** The firm's site, sent as the origin. It is served over plain HTTP only. */
export const YAYU_SITE = 'http://www.yy566.com';
/** The platform service the site's tracking page posts to. */
export const YAYU_LOOKUP = 'https://api.goods8.cn/OrderTrackLog/GetOrderTrackLogInfo';
// The platform's ids for the firm's tenant and shop, which the site reads from the platform for its own address.
const TENANT_ID = 1;
const SHOP_ID = 9;
/** The body the page posts for one number. */
export const yayuQuery = (number: string) => JSON.stringify({ PageIndex: 1, PageRows: 30, OrderCodes: [number], TenantId: TENANT_ID, ShopId: SHOP_ID });
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;

/** One lookup as the page makes it. Only HTTP 200 is an answer. */
async function readYayu(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(YAYU_LOOKUP, {
    method: 'POST', signal, body: yayuQuery(number),
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', Origin: YAYU_SITE, Referer: `${YAYU_SITE}/`,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: YAYU_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseYayuReply(body, number);
}

export class YayuTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYayuNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readYayu(number, this.options, signal, timeoutMs);
    // The service takes several seconds to answer. The first request gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'yayu-international', budgetMs: context.budgetMs ?? 30_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YayuTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'yayu-international', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeYayuNumber(number))),
  };
};
