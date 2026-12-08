import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InputRequiredError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { parsePickupMtaaniReply, PICKUP_MTAANI_MAX_BYTES, pickupMtaaniCaseLost, pickupMtaaniCode, PROVIDER, readPickupMtaaniError } from './parser.js';

export { normalizePickupMtaaniNumber, parsePickupMtaaniReply, pickupMtaaniCaseLost, pickupMtaaniCode } from './parser.js';
export { pickupMtaaniState } from './status.js';

/** The tracking page, sent as the referrer. */
export const PICKUP_MTAANI_PAGE = 'https://new.pickupmtaani.com/track-package';
/** Where the page asks for one package. */
export const pickupMtaaniLookup = (number: string) => `https://api.pickupmtaani.com/api/track/${encodeURIComponent(number)}`;
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|awsWafCookieDomainList|gokuProps|acw_sc__v2/i;

/** One lookup as the page makes it. */
async function readPickupMtaani(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(pickupMtaaniLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/plain, */*', Origin: 'https://new.pickupmtaani.com', Referer: `${PICKUP_MTAANI_PAGE}?package=${encodeURIComponent(number)}`,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: PICKUP_MTAANI_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 409, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
  if ([404, 409, 410].includes(response.status)) readPickupMtaaniError(response.status, body);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parsePickupMtaaniReply(body, number);
}

export class PickupMtaaniTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** A code or tracking id as typed, or the number with its tracking link, which keeps the code's letter case. */
  async fetch(raw: string, context: TrackingContext = {}, trackingUrl?: string | null): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const code = pickupMtaaniCode(raw, trackingUrl);
    const read = (signal: AbortSignal, timeoutMs: number) => readPickupMtaani(code, this.options, signal, timeoutMs);
    try {
      // The first gets half of the budget, so the retry fits in the rest.
      return await runSteps({ carrier: 'pickup-mtaani', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
        recorder: this.options.recorder ?? NOOP_RECORDER }, [
        { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
        networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
      ]);
    } catch (error) {
      // The tracker matches the code's letter case: a code in capitals it does not know may have had small letters.
      if (error instanceof NotFoundError && !trackingUrl && pickupMtaaniCaseLost(code)) {
        throw new InputRequiredError(PROVIDER, 'trackingUrl', `${PROVIDER} requires the tracking link, which keeps the package code’s letter case`);
      }
      throw error;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PickupMtaaniTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'pickup-mtaani', recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context, input.trackingUrl) };
};
