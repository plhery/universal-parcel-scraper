import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { COURIER_PLUS_MAX_BYTES, normalizeCourierPlusNumber, parseCourierPlusReply, PROVIDER } from './parser.js';

export { normalizeCourierPlusNumber, parseCourierPlusReply } from './parser.js';

/** The public tracking page, sent as the referrer. */
export const COURIER_PLUS_PAGE = 'https://selfservice.courierplus-ng.com/track-shipment';
/** The lookup the page posts numbers to. */
export const COURIER_PLUS_LOOKUP = 'https://client-api.courierplus-ng.com/api/v1/public/track';
/** The access token the page's script sends with every request, the same for every visitor. */
export const COURIER_PLUS_PUBLIC_TOKEN = '2|3gx1h8zCjQrSCeXNKR1jo1iNJFErmQJIgHA'; // gitleaks:allow
/** The body the page posts for one number. */
export const courierPlusRequest = (number: string) => JSON.stringify({ tracking_no: [number] });
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required/i;
const JSON_API = 'application/vnd.api+json';

/** One lookup as the page makes it. Only HTTP 200 is an answer. */
async function readCourierPlus(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(COURIER_PLUS_LOOKUP, {
    method: 'POST', signal, body: courierPlusRequest(number),
    // The page sends a fresh request key with each request, and no session for a visitor who has not signed in.
    headers: { Accept: JSON_API, 'Content-Type': JSON_API, PublicApiAccessToken: COURIER_PLUS_PUBLIC_TOKEN, 'Idm-Key': crypto.randomUUID(),
      Origin: 'https://selfservice.courierplus-ng.com', Referer: COURIER_PLUS_PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: COURIER_PLUS_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 422, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseCourierPlusReply(body, number);
}

export class CourierPlusTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCourierPlusNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readCourierPlus(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'courier-plus-ng', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CourierPlusTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'courier-plus-ng', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeCourierPlusNumber(number))),
  };
};
