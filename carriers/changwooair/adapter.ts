import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, CHANGWOO_MAX_BYTES, normalizeChangwooNumber, notJson, parseChangwoo, PROVIDER } from './parser.js';

export { changwooText, normalizeChangwooNumber, parseChangwoo } from './parser.js';

/** The tracking page, which gives a session's token, and the route its form posts the waybill to. The site is plain HTTP only. */
export const CHANGWOO_TRACKING = 'http://www.changwooair.com/Home/Tracking';
const ORIGIN = 'http://www.changwooair.com';
const REDIRECTS = [301, 302, 303, 307, 308];
// The tracking page is about 25 kB.
const PAGE_MAX_BYTES = 512 * 1024;
const DEFAULT_BUDGET_MS = 15_000;
// The anti-forgery cookie the page's token is bound to.
const ANTIFORGERY_COOKIE = /^\.AspNetCore\.Antiforgery\.[A-Za-z0-9_-]{1,40}$/;
const COOKIE_VALUE = /^[^\s;,]{1,1024}$/;
const TOKEN = /var RequestVerificationToken\s*=\s*['"]([\w-]{20,400})['"]/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;

/** The anti-forgery cookie the tracking page sets, which its form sends back. */
function sessionCookie(response: Response): string {
  const pair = response.headers.getSetCookie().map((header) => header.split(';', 1)[0] ?? '').map((value) => {
    const separator = value.indexOf('=');
    return { name: value.slice(0, Math.max(separator, 0)), value: value.slice(separator + 1) };
  }).find(({ name, value }) => ANTIFORGERY_COOKIE.test(name) && COOKIE_VALUE.test(value));
  if (!pair) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not open an anonymous session`);
  return `${pair.name}=${pair.value}`;
}

export class ChangwooTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /**
   * One lookup as the tracking page makes it: the page opens a session and gives its token, and its form posts the
   * waybill with the token. No account, captcha or browser.
   */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    // A request left without time fails as a timeout, which the retry can recover.
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const headers = { 'User-Agent': userAgentOf(this.options.userAgent), 'Accept-Language': 'zh-CN,zh;q=0.9,ko;q=0.8,en;q=0.5' };
    const options = { provider: PROVIDER, redirect: 'manual' as const, fetcher: this.options.fetcher,
      allowHttpStatuses: [...REDIRECTS, 400, 403, 404, 405, 410] };
    const referer = `${CHANGWOO_TRACKING}?${new URLSearchParams({ BL_NO: number })}`;

    const page = await fetchBounded(CHANGWOO_TRACKING, { method: 'GET', signal, headers: { ...headers, Accept: 'text/html,application/xhtml+xml' } },
      { ...options, maxBytes: PAGE_MAX_BYTES, timeoutMs: left() });
    const pageBody = decodeText(page.bytes);
    if (CHALLENGE.test(pageBody.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status: page.response.status });
    if (page.response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: page.response.status });
    const token = TOKEN.exec(pageBody)?.[1];
    if (!token) throw new SchemaError(PROVIDER, `${PROVIDER} tracking page gave no form token`);
    const cookie = sessionCookie(page.response);
    signal.throwIfAborted();

    const { response, bytes } = await fetchBounded(CHANGWOO_TRACKING, { method: 'POST', signal,
      body: new URLSearchParams({ BL_NO: number, __RequestVerificationToken: token }).toString(),
      headers: { ...headers, Accept: 'application/json, text/javascript, */*; q=0.01', Cookie: cookie, RequestVerificationToken: token,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', Origin: ORIGIN, Referer: referer } },
    { ...options, maxBytes: CHANGWOO_MAX_BYTES, timeoutMs: left() });
    // The form answers a token or session it does not take with HTTP 400, which says nothing about the number.
    if (response.status === 400) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the form's token`, { status: 400 });
    // An unknown waybill is HTTP 200 too; anything else is a moved route.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
    const body = decodeText(bytes).replace(/^\uFEFF/u, '');
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      notJson(body);
    }
    return parseChangwoo(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeChangwooNumber(raw);
    // An attempt that fails to reach the site, or hangs, gets one more in a new session: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ChangwooTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeChangwooNumber(number))),
  };
};
