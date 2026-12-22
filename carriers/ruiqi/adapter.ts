import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { trustingExpiredCertificate } from '../../core/transport/expiredCertificate.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeRuiqiNumber, parseRuiqiReply, PROVIDER, RUIQI_MAX_BYTES } from './parser.js';

export { normalizeRuiqiNumber, parseRuiqiReply } from './parser.js';

/** The site whose tracking bar makes the lookup, sent as the referrer. */
export const RUIQI_PAGE = 'https://www.ruiqiexpress.com/';
/** The request the tracking bar makes for one number. */
export const ruiqiLookup = (number: string) => `https://trackapi.ruiqiexpress.com/api/hualei/track?${new URLSearchParams({ documentCode: number })}`;
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;

/**
 * The certificate trackapi.ruiqiexpress.com still sends past its expiry, by its SHA-256 fingerprint. A renewed
 * certificate verifies as usual and needs no change here.
 */
const SERVED_CERTIFICATE = { host: 'trackapi.ruiqiexpress.com',
  fingerprint256: 'A4:66:6B:B4:F9:7A:54:B3:29:2A:0E:A6:80:DF:1E:80:1D:A3:3C:F8:75:11:89:77:0B:1B:90:BD:00:1E:CA:51' };
const trustingServed = trustingExpiredCertificate(SERVED_CERTIFICATE);

/** One lookup as the tracking bar makes it. Only HTTP 200 is an answer. */
async function readRuiqi(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(ruiqiLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/plain, */*', Origin: 'https://www.ruiqiexpress.com', Referer: RUIQI_PAGE,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: trustingServed(options.fetcher), maxBytes: RUIQI_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseRuiqiReply(body, number);
}

export class RuiqiTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeRuiqiNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readRuiqi(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'ruiqi', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new RuiqiTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'ruiqi', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeRuiqiNumber(number))),
  };
};
