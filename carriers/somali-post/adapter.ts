import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { normalizeSomaliPostNumber, parseSomaliPost, PROVIDER, SOMALI_POST_MAX_BYTES } from './parser.js';

/** The lookup posta.so's tracking page makes once the code's check digit is right. */
export const SOMALI_POST_API = 'https://www.posta.so/api/track/';
const REDIRECTS = [301, 302, 303, 307, 308];
// The page reads these answers' JSON `error`: a refused code, too many lookups, its upstream down.
const ANSWERED = [400, 429, 503];
// A missing route is not a missing item.
const GONE = [404, 405, 410];
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Vercel Security Checkpoint)|_cf_chl_opt|cf-turnstile|captcha/i;

export function somaliPostLookupUrl(number: string): string {
  return SOMALI_POST_API + encodeURIComponent(number);
}

function json(body: string, status: number): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Somali Post answered with a browser check', { cause });
    if (status !== 200) throw new UpstreamHttpError(PROVIDER, status);
    throw new SchemaError(PROVIDER, 'Somali Post returned a reply that is not JSON', { cause });
  }
}

/** The page's reading of an answer that is not a reply about the item. */
function refusal(status: number, payload: unknown): Error {
  const error = isRecord(payload) && typeof payload.error === 'string' ? payload.error : '';
  if (status === 400 || error === 'INVALID_S10') return new InvalidInputError(PROVIDER, 'Somali Post refused the item code');
  if (status === 429 || error === 'RATE_LIMIT') return new RateLimitedError(PROVIDER);
  return new TransportError(PROVIDER, 'Somali Post’s tracking provider is not responding', { status });
}

export class SomaliPostTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeSomaliPostNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(somaliPostLookupUrl(number), { method: 'GET', signal, headers: {
        Accept: 'application/json', Referer: 'https://www.posta.so/track', 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: SOMALI_POST_MAX_BYTES,
        redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, ...ANSWERED, ...GONE] });
      if (REDIRECTS.includes(response.status) || GONE.includes(response.status)) {
        throw new TransportError(PROVIDER, 'Somali Post tracking lookup is unavailable', { status: response.status });
      }
      const body = decodeText(bytes).replace(/^\uFEFF/, '').trim();
      if (!body) throw new IndeterminateError(PROVIDER, 'Somali Post returned an empty reply');
      const payload = json(body, response.status);
      if (response.status !== 200) throw refusal(response.status, payload);
      return parseSomaliPost(payload, number);
    };
    // A lookup that fails to reach the tracker, or hangs, gets one more try:
    // the first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'somali-post', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SomaliPostTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'somali-post', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    // An item that has not reached Somalia gets the same reply as an unknown code: it settles nothing.
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSomaliPostNumber(number)),
      { inconclusive: (error) => error instanceof IndeterminateError && error.reason === 'portal_not_found' }),
  };
};
