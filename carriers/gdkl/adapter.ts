import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { CARRIER, GDKL_MAX_BYTES, normalizeGdklNumber, parseGdkl, PROVIDER } from './parser.js';

export { gdklWording, normalizeGdklNumber, parseGdkl } from './parser.js';

/** The firm's site, plain HTTP only. */
export const GDKL_SITE = 'http://www.gdkuailong.com/';
/** The query its waybill page (pg-kd.html) posts the number to. */
export const GDKL_QUERY = `${GDKL_SITE}?c=plugin&pluginid=kd100`;
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha|验证码|滑块|SamWAF|Access denied|访问被拒绝|您的访问被阻止/i;
const DEFAULT_BUDGET_MS = 20_000;

export class GdklTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    // The form field alone: no session, cookie or account.
    const { response, bytes } = await fetchBounded(GDKL_QUERY, { method: 'POST', signal, headers: {
      Accept: 'text/html, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Referer: `${GDKL_SITE}pg-kd.html`, 'X-Requested-With': 'XMLHttpRequest', 'User-Agent': userAgentOf(this.options.userAgent),
    }, body: new URLSearchParams({ ordernum: number }).toString() }, { provider: PROVIDER, fetcher: this.options.fetcher,
      maxBytes: GDKL_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)), redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 429, 500, 502, 503] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
    const body = decodeText(bytes);
    if (response.status !== 200) {
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Kuailong Logistics answered with a verification page');
      // An unknown number is HTTP 200 too; a redirect or a missing page is a moved route.
      throw new TransportError(PROVIDER, 'Kuailong Logistics tracking is unavailable', { status: response.status });
    }
    return parseGdkl(body, number, Date.now());
  }

  fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeGdklNumber(raw);
    // A read that fails to reach the site, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new GdklTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
