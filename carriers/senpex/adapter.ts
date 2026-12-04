import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeSenpexNumber, parseSenpexReply, PROVIDER, SENPEX_MAX_BYTES } from './parser.js';

export { normalizeSenpexNumber, parseSenpexReply, SENPEX_STATUSES } from './parser.js';

const ORIGIN = 'https://web.senpex.com';
/** The service the tracking page's script asks for one delivery. */
export const SENPEX_LOOKUP = 'https://be-services.senpex.com/webservices/?service=GetPackDetailsByGuid&api_version=4&module=tracking';
const REDIRECTS = [301, 302, 303, 307, 308];
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|\/cdn-cgi\/challenge-platform\/|<title>\s*(?:Just a moment|Attention Required|Access Denied)/i;

/** The list the page posts, as it posts it: the id, what to include, and the fields its script adds to every call. */
function requestBody(id: string, userAgent: string): string {
  return JSON.stringify([{
    pack_guid: id, track_type: 2, include_images: true, include_bidders: false, include_tips: true, include_rate: true,
    include_routes: true, include_history: true,
    log_device_id: 'Admin Panel', log_user_argent: userAgent, log_device_type: 'WEB_PAGE', log_timezone: 0,
  }]);
}

/** One market's answer. Only HTTP 200 is an answer. */
async function ask(id: string, market: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const userAgent = userAgentOf(options.userAgent);
  const { response, bytes } = await fetchBounded(SENPEX_LOOKUP, {
    method: 'POST', signal, body: requestBody(id, userAgent),
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', Country: market, pcountry: market,
      Origin: ORIGIN, Referer: `${ORIGIN}/`, 'User-Agent': userAgent },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: SENPEX_MAX_BYTES, timeoutMs, redirect: 'manual',
    allowHttpStatuses: [...REDIRECTS, 400, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status: response.status });
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the lookup`, { status: response.status });
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseSenpexReply(body, id);
}

/**
 * One lookup: the United States, then Canada for an id the first does not hold. The page asks in its visitor's market,
 * the United States unless the link's `?c=` names another, and the number alone does not keep a Canadian link's `ca`.
 */
async function readSenpex(id: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const deadline = performance.now() + timeoutMs;
  try {
    // The first market gets half of the time, so the second can still be asked.
    return await ask(id, 'us', options, signal, Math.max(1, Math.floor(timeoutMs / 2)));
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error;
  }
  signal.throwIfAborted();
  return ask(id, 'ca', options, signal, Math.max(1, Math.floor(deadline - performance.now())));
}

export class SenpexTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const id = normalizeSenpexNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readSenpex(id, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'senpex', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SenpexTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'senpex', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeSenpexNumber(number))),
  };
};
