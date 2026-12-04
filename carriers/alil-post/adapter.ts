import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ALIL_POST_MAX_BYTES, alilPostError, alilPostResult, normalizeAlilPostNumber, parseAlilPostCarrier, parseAlilPostOps,
  PROVIDER } from './parser.js';

export { alilPostResult, normalizeAlilPostNumber, parseAlilPostCarrier, parseAlilPostOps } from './parser.js';

/** The page that holds the tracking form, sent as the referrer. */
export const ALIL_POST_PAGE = 'https://alilpost.com/en/';
/** The address the form posts to. */
export const ALIL_POST_LOOKUP = 'https://alilpost.com/api/tracking';
/** The body the form posts for one number: Alil Post's own steps (`ops`), then the carrier's scans (`carrier`). */
export const alilPostRequest = (number: string, scope: 'ops' | 'carrier') => JSON.stringify({ number, lang: 'en', scope });
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required|awsWafCookieDomainList|gokuProps/i;

type Options = { fetcher?: typeof fetch; userAgent?: string };

/** One post as the page makes it. A bot check or a rate limit is no answer. */
async function ask(number: string, scope: 'ops' | 'carrier', options: Options, signal: AbortSignal, timeoutMs: number) {
  const { response, bytes } = await fetchBounded(ALIL_POST_LOOKUP, {
    method: 'POST', signal, body: alilPostRequest(number, scope),
    headers: { Accept: '*/*', 'Content-Type': 'application/json', Origin: 'https://alilpost.com', Referer: ALIL_POST_PAGE,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: ALIL_POST_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 422, 429, 500, 502, 503, 504] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  return { status: response.status, body };
}

/**
 * One lookup as the page makes it: Alil Post's steps, then, when the site says so, the carrier's scans. Only HTTP 200
 * is an answer, save the sentence the site gives when it could not get the carrier's scans: the page then shows Alil
 * Post's steps alone, and so does the adapter, as a partial history.
 */
async function readAlilPost(number: string, options: Options, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(1, deadline - Date.now());
  const ops = await ask(number, 'ops', options, signal, left());
  if (ops.status !== 200 && alilPostError(ops.body)) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (ops.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: ops.status });
  const { rows, carrier } = parseAlilPostOps(ops.body, number);
  if (!carrier) return alilPostResult(rows);
  const rest = await ask(number, 'carrier', options, signal, left());
  if (alilPostError(rest.body)) return alilPostResult(rows, true);
  if (rest.status === 200) return alilPostResult([...rows, ...parseAlilPostCarrier(rest.body)]);
  throw new TransportError(PROVIDER, `${PROVIDER} carrier lookup is unavailable`, { status: rest.status });
}

export class AlilPostTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAlilPostNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readAlilPost(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'alil-post', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AlilPostTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'alil-post', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeAlilPostNumber(number))),
  };
};
