import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, RateLimitedError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { MAKESEND_MAX_BYTES, normalizeMakesendNumber, parseMakesendReply, parseMakesendSignature, PROVIDER } from './parser.js';

export { normalizeMakesendNumber, parseMakesendReply, parseMakesendSignature } from './parser.js';

const ORIGIN = 'https://app.makesend.asia';
/** The tracking page, sent as the referrer. */
export const MAKESEND_PAGE = `${ORIGIN}/tracking`;
/** The route that gives every visitor the values the lookup is signed with. */
export const MAKESEND_SIGNER = `${ORIGIN}/api/generateAPIHeader`;
/** The lookup the page makes for one number. */
export const MAKESEND_LOOKUP = 'https://api-merchant.makesend.asia/api/msa/tracking';
const REDIRECTS = [301, 302, 303, 307, 308];
// The service's answer to a signature it does not accept: HTTP 402 with `{resCode: 403, message: "Token verify failed"}`.
const REFUSED = [401, 402];
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|\/cdn-cgi\/challenge-platform\/|<title>\s*(?:Just a moment|Attention Required|Access Denied)/i;

/** The same failure without the request details fetchBounded attaches: they hold the visit's signature. */
function withoutSignature(error: unknown): unknown {
  if (error instanceof UpstreamHttpError) return new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
  if (error instanceof UpstreamNetworkError) return new UpstreamNetworkError(error.provider, error.cause);
  return error;
}

/** A refusal in place of a reply: a bot check, a rate limit, or the web server's 403 page. */
function refusal(status: number, body: string, what: string): void {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status });
  if (status === 429) throw new RateLimitedError(PROVIDER);
  if (status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the ${what}`, { status });
}

/** One lookup as the page makes it: the signature, then the number. Only HTTP 200 is an answer. */
async function readMakesend(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const deadline = performance.now() + timeoutMs;
  const left = () => Math.max(1, Math.floor(deadline - performance.now()));
  const userAgent = userAgentOf(options.userAgent);
  const allowHttpStatuses = [...REDIRECTS, ...REFUSED, 400, 403, 404, 405, 410, 419, 429, 500, 502, 503];
  try {
    // The web server refuses a post without a length, so the empty form goes out with one.
    const signer = await fetchBounded(MAKESEND_SIGNER, {
      method: 'POST', signal, body: '',
      headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest', Origin: ORIGIN, Referer: MAKESEND_PAGE, 'User-Agent': userAgent },
    }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: 64 * 1024, timeoutMs: left(), redirect: 'manual', allowHttpStatuses });
    const signed = decodeText(signer.bytes, 'utf-8');
    refusal(signer.response.status, signed, 'signature');
    if (signer.response.status !== 200) {
      throw new TransportError(PROVIDER, `${PROVIDER} signature route is unavailable`, { status: signer.response.status });
    }
    const { clientToken, timeStamp, signature } = parseMakesendSignature(signed);
    signal.throwIfAborted();
    const { response, bytes } = await fetchBounded(MAKESEND_LOOKUP, {
      method: 'POST', signal, body: JSON.stringify({ trackingID: number }),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Client-Token': clientToken, 'Time-Stamp': timeStamp,
        'Time-Signature': signature, Origin: ORIGIN, Referer: `${ORIGIN}/`, 'User-Agent': userAgent },
    }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: MAKESEND_MAX_BYTES, timeoutMs: left(), redirect: 'manual', allowHttpStatuses });
    const body = decodeText(bytes, 'utf-8');
    refusal(response.status, body, 'lookup');
    if (REFUSED.includes(response.status)) {
      throw new IndeterminateError(PROVIDER, `${PROVIDER} did not accept the lookup's signature`, { reason: 'session_rejected' });
    }
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
    return parseMakesendReply(body, number);
  } catch (error) {
    throw withoutSignature(error);
  }
}

export class MakesendTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeMakesendNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readMakesend(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'makesend', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new MakesendTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'makesend', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeMakesendNumber(number))),
  };
};
