import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { KURLY_NEXTMILE_MAX_BYTES, normalizeKurlyNextmileNumber, parseKurlyNextmileReply, PROVIDER } from './parser.js';

export { kurlyLevelStage, kurlyStepStage, normalizeKurlyNextmileNumber, parseKurlyNextmileReply } from './parser.js';

/** The site of the tracking page, sent as the origin. */
export const KURLY_NEXTMILE_SITE = 'https://www.kurlynextmile.com';
/** The request the page makes for one waybill. */
export const kurlyNextmileLookup = (number: string) => `https://dos-app-api.kurly.com/la-tms/tracker/nextmile/${encodeURIComponent(number)}`;
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|awsWafCookieDomainList|gokuProps|acw_sc__v2/i;

/** One lookup as the page makes it. Only HTTP 200 is an answer. */
async function readKurlyNextmile(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(kurlyNextmileLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', Origin: KURLY_NEXTMILE_SITE, Referer: `${KURLY_NEXTMILE_SITE}/`,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: KURLY_NEXTMILE_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseKurlyNextmileReply(body, number);
}

export class KurlyNextmileTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeKurlyNextmileNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readKurlyNextmile(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'kurly-nextmile', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new KurlyNextmileTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'kurly-nextmile', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeKurlyNextmileNumber(number))),
  };
};
