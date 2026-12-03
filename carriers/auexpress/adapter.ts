import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { AUEXPRESS_MAX_BYTES, normalizeAuExpressNumber, parseAuExpressReply, PROVIDER } from './parser.js';

export { normalizeAuExpressNumber, parseAuExpressReply } from './parser.js';

/** The site the tracking page is on, sent as the origin and the referrer. */
export const AUEXPRESS_SITE = 'https://www.auexpress.com';
/** The request the page makes for one number, in English. */
export const auExpressLookup = (number: string) =>
  `https://aueapi.aws-api-gateway.auexpress.cn/api/ShipmentOrderTrack/EN?${new URLSearchParams({ OrderId: number })}`;
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// The service's own reply, which it also sends with HTTP 400 for some numbers it does not hold.
const REPLY = /^\s*\{\s*"Code"\s*:/;

/** One lookup as the page makes it. HTTP 200 is an answer, and HTTP 400 when it carries the service's reply. */
async function readAuExpress(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(auExpressLookup(number), {
    method: 'GET', signal,
    // The page sends its JSON content type on the GET too.
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', Origin: AUEXPRESS_SITE,
      Referer: `${AUEXPRESS_SITE}/`, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: AUEXPRESS_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200 && !(response.status === 400 && REPLY.test(body))) {
    throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseAuExpressReply(body, number, response.status);
}

export class AuExpressTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAuExpressNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readAuExpress(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'auexpress', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AuExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'auexpress', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeAuExpressNumber(number))),
  };
};
