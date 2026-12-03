import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { HX_MAX_BYTES, normalizeHxNumber, parseHxReply, PROVIDER } from './parser.js';

export { normalizeHxNumber, parseHxReply } from './parser.js';

/** The homepage, whose tracking form makes the lookup, sent as the referrer. */
export const HX_PAGE = 'https://www.hx-ep.com/';
/** The site's WordPress service, which the form posts to. */
export const HX_LOOKUP = 'https://www.hx-ep.com/wp-admin/admin-ajax.php';
/** The form's fields for one number, in the order the page sends them. */
export const hxForm = (number: string) => new URLSearchParams({ action: 'massActivity', user_action: 'tracking', billcodelist: number }).toString();
// A bot check Alibaba Cloud's edge, which fronts the site, or another firewall could put in place of the reply.
const CHALLENGE = /acw_sc__v2|aliyun_?waf|_____tmd_____|_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|访问验证|滑动验证)/i;

/** One lookup as the form makes it. Only HTTP 200 is an answer. */
async function readHx(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(HX_LOOKUP, {
    method: 'POST', signal, body: hxForm(number),
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest', Origin: 'https://www.hx-ep.com', Referer: HX_PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: HX_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503, 504] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseHxReply(body, number);
}

export class HxTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeHxNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readHx(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'hx-express', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HxTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'hx-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeHxNumber(number))),
  };
};
