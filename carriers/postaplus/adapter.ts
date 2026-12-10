import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizePostaPlusNumber, parsePostaPlusReply, POSTAPLUS_MAX_BYTES, PROVIDER } from './parser.js';

export { normalizePostaPlusNumber, parsePostaPlusReply } from './parser.js';

/** The tracker the home page's script posts to, asked for its times on UTC. */
export const POSTAPLUS_LOOKUP = 'https://www.postaplus.com/api/postastagingservices/ShipmentTracking?timeZoneId=UTC';
const PAGE = 'https://www.postaplus.com/';
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or a firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Request Rejected|_Incapsula_Resource|captcha/i;

/** The home page's request body for one waybill. */
export function postaPlusBody(number: string): string {
  return JSON.stringify([{ ShipmentNo: number }]);
}

export class PostaPlusTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizePostaPlusNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(POSTAPLUS_LOOKUP, { method: 'POST', signal, body: postaPlusBody(number),
        headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', Origin: 'https://www.postaplus.com',
          Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: POSTAPLUS_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 400, 403, 404, 405, 410, 429, 500, 502, 503] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      const body = decodeText(bytes, 'utf-8');
      if (!/json/i.test(response.headers.get('content-type') ?? '') && CHALLENGE.test(body.slice(0, 64_000))) {
        throw new ChallengeError(PROVIDER, 'PostaPlus answered with a browser check');
      }
      // An unknown waybill is HTTP 200 too; anything else is a moved route or a failing service.
      if (response.status !== 200) throw new TransportError(PROVIDER, 'PostaPlus tracking lookup is unavailable', { status: response.status });
      return parsePostaPlusReply(body, number);
    };
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of the budget, so the
    // retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PostaPlusTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizePostaPlusNumber(number))),
  };
};
