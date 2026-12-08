import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { LTL_KR_MAX_BYTES, normalizeLtlKrNumber, parseLtlKrReply, PROVIDER } from './parser.js';

export { normalizeLtlKrNumber, parseLtlKrReply } from './parser.js';
export { ltlKrStage } from './status.js';

/** The order page, sent as the referrer. */
export const LTL_KR_PAGE = 'https://ltl.kr/order';
/** Where the page asks for a waybill's rows. */
export const ltlKrLookup = (number: string) => `https://ltl.kr/ltl-api/interfaces/api/searchInvoiceInfo?${new URLSearchParams({ number })}`;
// The page's script sends the same pair for every visitor.
const ACCESS = { accessid: 'L00861243', accesskey: 'GVWG0BUR6X-BGX-KBMKWP6K4R3ATJ0BPVRD6PERW' }; // gitleaks:allow
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|awsWafCookieDomainList|gokuProps|acw_sc__v2/i;

/** One lookup as the page makes it. Only HTTP 200 is an answer. */
async function readLtlKr(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(ltlKrLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/plain, */*', ...ACCESS, Referer: LTL_KR_PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: LTL_KR_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseLtlKrReply(body, number);
}

export class LtlKrTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeLtlKrNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readLtlKr(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'ltl-kr', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LtlKrTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'ltl-kr', recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context) };
};
