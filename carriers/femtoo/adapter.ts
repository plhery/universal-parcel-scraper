/**
 * Femtoo's tracking page on femtoo.cn embeds its tracker, look.femtoo.cn, which posts the number to its own
 * `/api/front/logistics/list` and answers `{code, msg, data}` with the orders found.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, FEMTOO_MAX_BYTES, normalizeFemtooNumber, parseFemtoo, PROVIDER } from './parser.js';

export { normalizeFemtooNumber, parseFemtoo } from './parser.js';

export const FEMTOO_PAGE = 'https://look.femtoo.cn/';
export const FEMTOO_LOOKUP = 'https://look.femtoo.cn/api/front/logistics/list';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|webblock|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const ALLOWED = [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 500, 502, 503];
const DEFAULT_BUDGET_MS = 15_000;

/** The reply's JSON; a page in its place is a check or a moved route. */
export function femtooPayload(status: number, body: string): unknown {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
  if (status !== 200) throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status });
  try {
    return JSON.parse(body);
  } catch (error) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not JSON`, { cause: error });
  }
}

export class FemtooTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(FEMTOO_LOOKUP, {
      method: 'POST', signal, body: JSON.stringify({ codes: number }), headers: {
        Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json',
        Origin: 'https://look.femtoo.cn', Referer: `${FEMTOO_PAGE}?code=${number}`, 'User-Agent': userAgentOf(this.options.userAgent),
      },
    }, { provider: CARRIER, fetcher: this.options.fetcher, maxBytes: FEMTOO_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: ALLOWED });
    return parseFemtoo(femtooPayload(response.status, decodeText(bytes, 'utf-8').replace(/^\uFEFF/, '').trim()), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeFemtooNumber(raw);
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new FemtooTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeFemtooNumber(number))),
  };
};
