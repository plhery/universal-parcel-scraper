import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeXdNumber, parseXdPage, PROVIDER, XD_MAX_BYTES } from './parser.js';

export { normalizeXdNumber, parseXdPage, xdWording } from './parser.js';
export { xdStage } from './status.js';

/** The waybill query, an ASP.NET form that posts back to itself. */
export const XD_PAGE = 'https://www.xdexpress.com.au/Express.aspx';
// The fields the form posts back; without them the page answers with the empty form.
const STATE_FIELDS = ['__VIEWSTATE', '__VIEWSTATEGENERATOR', '__EVENTVALIDATION'] as const;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent/i;

type Options = { fetcher?: typeof fetch; userAgent?: string };

/** The hidden fields of the form, which a lookup posts back. */
export function xdFormState(html: string): Record<string, string> {
  const state: Record<string, string> = {};
  for (const name of STATE_FIELDS) {
    const tag = new RegExp(`<input\\b[^>]*\\bname="${name}"[^>]*>`, 'i').exec(html)?.[0];
    const value = tag && /\bvalue="([^"]*)"/i.exec(tag)?.[1];
    if (value !== undefined && value !== null && value !== '') state[name] = value.replace(/&amp;/g, '&').replace(/&#43;/g, '+').replace(/&#47;/g, '/').replace(/&#61;/g, '=');
  }
  if (!state.__VIEWSTATE) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a query page without its form`);
  }
  return state;
}

async function request(url: string, init: RequestInit, options: Options, signal: AbortSignal, timeoutMs: number): Promise<string> {
  const { response, bytes } = await fetchBounded(url, {
    ...init, signal,
    headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': userAgentOf(options.userAgent), ...(init.headers as Record<string, string> | undefined) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: XD_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} query page is unavailable`, { status: response.status });
  return decodeText(bytes, 'utf-8');
}

/** One lookup as the page makes it: the form, then the number posted back with its state. Only HTTP 200 is an answer. */
async function readXd(number: string, options: Options, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const deadline = Date.now() + timeoutMs;
  const form = await request(XD_PAGE, { method: 'GET' }, options, signal, timeoutMs);
  const body = new URLSearchParams({ ...xdFormState(form), txtNo: number, btnSearch: '查询' });
  const page = await request(XD_PAGE, {
    method: 'POST', body: body.toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://www.xdexpress.com.au', Referer: XD_PAGE },
  }, options, signal, deadline - Date.now());
  return parseXdPage(page, number);
}

export class XdTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeXdNumber(raw);
    const options = { fetcher: this.options.fetcher, userAgent: this.options.userAgent };
    const read = (signal: AbortSignal, timeoutMs: number) => readXd(number, options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'xd-express', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new XdTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'xd-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeXdNumber(number))) };
};
