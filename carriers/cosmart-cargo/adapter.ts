/**
 * Cosmart Cargo's (汇智通) site, szcosmart.cn, opens its tracking page on the 运物云 (Yunwuyun) forwarding system
 * with its tenant code, `fms.yunwuyun.com/routes-ywy.html?tenantCode=HZT`. The page posts the numbers to
 * `/api/fms/bizTrace/queryTraceInfoCondition` with that tenant code and gets back the jobs they match.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, COSMART_MAX_BYTES, normalizeCosmartNumber, parseCosmart, PROVIDER } from './parser.js';

export { normalizeCosmartNumber, parseCosmart } from './parser.js';

/** Cosmart's tenant on Yunwuyun; the lookup answers for this tenant's jobs only. */
export const COSMART_TENANT = 'HZT';
export const COSMART_PAGE = `https://fms.yunwuyun.com/routes-ywy.html?tenantCode=${COSMART_TENANT}`;
export const COSMART_LOOKUP = 'https://fms.yunwuyun.com/api/fms/bizTrace/queryTraceInfoCondition';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|webblock|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const ALLOWED = [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 500, 502, 503];
const DEFAULT_BUDGET_MS = 15_000;

/** The reply's JSON; a page in its place is a check or a moved route. */
export function cosmartPayload(status: number, body: string): unknown {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
  if (status !== 200) throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status });
  try {
    return JSON.parse(body);
  } catch (error) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not JSON`, { cause: error });
  }
}

export class CosmartTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(COSMART_LOOKUP, {
      method: 'POST', signal, body: JSON.stringify({ tenantCode: COSMART_TENANT, conditionNos: [number] }), headers: {
        Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json',
        Origin: 'https://fms.yunwuyun.com', Referer: COSMART_PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
      },
    }, { provider: CARRIER, fetcher: this.options.fetcher, maxBytes: COSMART_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: ALLOWED });
    return parseCosmart(cosmartPayload(response.status, decodeText(bytes, 'utf-8').replace(/^\uFEFF/, '').trim()), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCosmartNumber(raw);
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CosmartTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeCosmartNumber(number))),
  };
};
