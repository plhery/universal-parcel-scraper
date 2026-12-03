import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { normalizeYihangNumber, parseYihangReply, PROVIDER, YIHANG_MAX_BYTES } from './parser.js';

export { normalizeYihangNumber, parseYihangReply } from './parser.js';

/** The firm's site, served over plain HTTP only. */
export const YIHANG_SITE = 'http://sz-yihang.cn';
/** The lookup the result page posts to. */
export const YIHANG_LOOKUP = `${YIHANG_SITE}/check/getguiji.aspx`;
/** The result page for one number, which the site's search opens and the page's script reads. */
export const yihangPage = (number: string) => `${YIHANG_SITE}/res.aspx?q=${encodeURIComponent(number)}`;
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;

/** One lookup as the page makes it. Only HTTP 200 is an answer. */
async function readYihang(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(YIHANG_LOOKUP, {
    method: 'POST', signal, body: new URLSearchParams({ q: number }),
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest', Origin: YIHANG_SITE, Referer: yihangPage(number), 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: YIHANG_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseYihangReply(body, number);
}

export class YihangTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYihangNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readYihang(number, this.options, signal, timeoutMs);
    // A lookup that fails to reach the server, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'yihang-international', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YihangTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'yihang-international', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeYihangNumber(number))),
  };
};
