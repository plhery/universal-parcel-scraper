import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { EXPRESS_RU_MAX_BYTES, normalizeExpressRuNumber, parseExpressRuBox, parseExpressRuStatuses, PROVIDER } from './parser.js';

export { normalizeExpressRuNumber, parseExpressRuBox, parseExpressRuStatuses } from './parser.js';

/** The tracking page, sent as the referrer. */
export const EXPRESS_RU_PAGE = 'https://www.express.ru/office/tracking';
/** The address the tracking box posts to. */
export const EXPRESS_RU_BOX = 'https://www.express.ru/office/tracking';
// The key the tracking page gives every visitor for its waybill rows.
const PAGE_KEY = 'Wtvp1UXNEYvN0TnpL9snK9q9bG1uRyYq'; // gitleaks:allow
/** The request the page makes for a waybill's rows. */
export const expressRuStatuses = (number: string) =>
  `https://www.express.ru/api/tracking?${new URLSearchParams({ track_code: number, key: PAGE_KEY, only_bill: 'on' })}`;
// DDoS-Guard fronts express.ru, and a CDN or firewall could put its check in place of the reply.
const CHALLENGE = /ddos-guard|__ddg|_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Checking your browser)/i;

type Options = { fetcher?: typeof fetch; userAgent?: string };

async function request(url: string, init: RequestInit, options: Options, signal: AbortSignal, timeoutMs: number): Promise<string> {
  const { response, bytes } = await fetchBounded(url, {
    ...init, signal,
    headers: { Accept: '*/*', 'X-Requested-With': 'XMLHttpRequest', Origin: 'https://www.express.ru', Referer: EXPRESS_RU_PAGE,
      'User-Agent': userAgentOf(options.userAgent), ...init.headers as Record<string, string> },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: EXPRESS_RU_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  // The service answers a key it does not take with HTTP 403.
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return body;
}

/**
 * One lookup as the page makes it: the tracking box, and when it lists nothing, which it does not call an unknown
 * number, the waybill service, which says when no shipment is registered under the number.
 */
async function readExpressRu(number: string, options: Options, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const deadline = Date.now() + timeoutMs;
  const box = await request(EXPRESS_RU_BOX, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body: new URLSearchParams({ track_code: number, number, isForm: '1', lang: 'ru' }).toString(),
  }, options, signal, timeoutMs);
  const listed = parseExpressRuBox(box, number);
  if (listed) return listed;
  return parseExpressRuStatuses(await request(expressRuStatuses(number), { method: 'GET' }, options, signal, deadline - Date.now()), number);
}

export class ExpressRuTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeExpressRuNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readExpressRu(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'express-ru', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ExpressRuTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'express-ru', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeExpressRuNumber(number))),
  };
};
