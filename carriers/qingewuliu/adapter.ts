import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { CARRIER, normalizeQingeNumber, parseQinge, PROVIDER, QINGE_MAX_BYTES, qingeFormFields } from './parser.js';

export { normalizeQingeNumber, parseQinge, qingeFormFields, qingeWording } from './parser.js';

/** The site's query page, which posts the number back to itself. The host answers plain HTTP only. */
export const QINGE_QUERY = 'http://www.qingewuliu.cn/wl_ydcx.aspx';
const REDIRECTS = [301, 302, 303, 307, 308];
const GONE = [404, 405, 410];

export class QingeTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async request(form: string | null, signal: AbortSignal, timeoutMs: number): Promise<string> {
    const headers: Record<string, string> = { Accept: 'text/html,application/xhtml+xml', 'User-Agent': userAgentOf(this.options.userAgent) };
    if (form !== null) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    const { response, bytes } = await fetchBounded(QINGE_QUERY,
      form === null ? { method: 'GET', signal, headers } : { method: 'POST', signal, headers, body: form }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: QINGE_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: [...REDIRECTS, ...GONE, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
    // An unknown number is HTTP 200 too; a redirect or a missing page is a moved route.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} query page is unavailable`, { status: response.status });
    return decodeText(bytes);
  }

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const started = Date.now();
    // The page's own form, read first for the view state it posts back; no cookie, session or account.
    const fields = qingeFormFields(await this.request(null, signal, timeoutMs / 2));
    const form = new URLSearchParams({ ...fields, danhao: number, Button1: '立即查询' }).toString();
    const page = await this.request(form, signal, timeoutMs - (Date.now() - started));
    return parseQinge(page, number, Date.now());
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeQingeNumber(raw);
    // A request that fails to reach the site, or hangs, gets one more try:
    // the first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new QingeTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeQingeNumber(number))),
  };
};
