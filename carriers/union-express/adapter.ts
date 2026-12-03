import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeUnionExpressNumber, parseUnionExpressReply, PROVIDER, UNION_EXPRESS_MAX_BYTES } from './parser.js';

const ORIGIN = 'https://www.szlhyt.com';
/** The waybill inquiry page, which opens the session and carries the token its lookup sends. */
export const PAGE = `${ORIGIN}/package-inquiry`;
/** The lookup the inquiry page's script posts its form to. */
export const LOOKUP = `${ORIGIN}/api/queryTracks`;
const PAGE_MAX_BYTES = 1024 * 1024;
const REFUSALS = [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 419, 429];
const TOKEN = /<meta\s+name="csrf-token"\s+content="([A-Za-z0-9_-]{8,256})"/;
const COOKIE = /^[A-Za-z0-9_-]{1,64}=[^\s;,]{1,1024}$/;

/** The cookies the page set, as name=value pairs: its PHP session and its language. */
function pageCookies(response: Response): string {
  return response.headers.getSetCookie().map((header) => header.split(';', 1)[0]!.trim()).filter((pair) => COOKIE.test(pair)).join('; ');
}

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** One attempt: the inquiry page for its session and token, then the number alone, as the page's form posts it. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    // A request left without time fails as a timeout, which the retry can recover.
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const userAgent = userAgentOf(this.options.userAgent);
    const page = await fetchBounded(PAGE, { method: 'GET', signal, headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': userAgent } },
      { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: PAGE_MAX_BYTES, timeoutMs: left(), redirect: 'manual', allowHttpStatuses: REFUSALS });
    if (page.response.status === 429) throw new RateLimitedError(PROVIDER);
    if (page.response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} inquiry page is unavailable`, { status: page.response.status });
    const token = TOKEN.exec(decodeText(page.bytes, 'utf-8'))?.[1];
    // A page without the token is not the inquiry page: a block page or a moved site.
    if (!token) throw new TransportError(PROVIDER, `${PROVIDER} inquiry page carries no lookup token`);
    const cookies = pageCookies(page.response);

    const form = new FormData();
    form.set('order_sn', number);
    const { response, bytes } = await fetchBounded(LOOKUP, { method: 'POST', signal, body: form, headers: {
      Accept: 'application/json, text/javascript, */*; q=0.01', 'X-CSRF-TOKEN': token, 'X-Requested-With': 'XMLHttpRequest',
      Origin: ORIGIN, Referer: PAGE, 'User-Agent': userAgent, ...(cookies ? { Cookie: cookies } : {}),
    } }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: UNION_EXPRESS_MAX_BYTES, timeoutMs: left(), redirect: 'manual',
      allowHttpStatuses: REFUSALS });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // The lookup answers every number with HTTP 200; a redirect, a refused token or a missing route is an unavailable service.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} lookup is unavailable`, { status: response.status });
    const body = decodeText(bytes, 'utf-8').trim();
    if (body.startsWith('<')) throw new TransportError(PROVIDER, `${PROVIDER} answered the lookup with a page`);
    return parseUnionExpressReply(body);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeUnionExpressNumber(raw);
    // An attempt that fails to reach the site, or hangs, gets one more in a new session: the first gets half of the budget.
    return runSteps({ carrier: 'union-express', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'union-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeUnionExpressNumber(number))),
  };
};
