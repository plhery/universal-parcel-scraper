import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CATHEDIS_MAX_BYTES, normalizeCathedisNumber, parseCathedisReply, PROVIDER } from './parser.js';

export { CATHEDIS_CODES, normalizeCathedisNumber, parseCathedisReply } from './parser.js';

/** The tracking page for one number, sent as the referrer. */
export const cathedisPage = (number: string) => `https://www.cathedis.ma/fr/suivi/?${new URLSearchParams({ code: number })}`;
/** The request the page makes for one number. */
export const cathedisLookup = (number: string) => `https://www.cathedis.ma/api/tracking/${encodeURIComponent(number)}/`;
// A bot check the host could put in place of the reply.
const CHALLENGE = /Vercel Security Checkpoint|_cf_chl_opt|cf-turnstile|<title>\s*Just a moment/i;

/** One lookup as the page makes it. Only HTTP 200 is an answer. */
async function readCathedis(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(cathedisLookup(number), {
    method: 'GET', signal,
    headers: { Accept: '*/*', Referer: cathedisPage(number), 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: CATHEDIS_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503, 504] });
  const body = decodeText(bytes, 'utf-8');
  if (response.headers.get('x-vercel-mitigated') === 'challenge' || CHALLENGE.test(body.slice(0, 64_000))) {
    throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  }
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseCathedisReply(body, number);
}

export class CathedisTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCathedisNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readCathedis(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'cathedis', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CathedisTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'cathedis', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeCathedisNumber(number))),
  };
};
