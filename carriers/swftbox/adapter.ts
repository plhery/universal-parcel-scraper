import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeSwftboxNumber, parseSwftboxReply, PROVIDER, SWFTBOX_MAX_BYTES } from './parser.js';

export { normalizeSwftboxNumber, parseSwftboxReply, swftboxStage } from './parser.js';

/** The tracker's site, sent as the origin. */
export const SWFTBOX_SITE = 'https://t.swftbox.com';
/** The tracker's page for one id, sent as the referrer. */
export const swftboxPage = (number: string) => `${SWFTBOX_SITE}/${encodeURIComponent(number)}`;
/** The GraphQL service the page asks. */
export const SWFTBOX_LOOKUP = 'https://slifer.swftbox.com/graphql';
/** The page's own query for an id it opens, as its script prints it. */
export const SWFTBOX_QUERY = `query OrderBySwftboxTracking($swftboxTracking: String!) {
  OrderBySwftboxTracking(swftboxTracking: $swftboxTracking) {
    id
    reference
    swftboxTracking
    isReverse
    state
    stage
    status
    failedAttemptCount
    createdAt
    isInternational
    isRemote
    timing {
      expectedPickupDateStart
      expectedPickupDateEnd
      expectedDropDateStart
      expectedDropDateEnd
      originalExpectedDropDateStart
      originalExpectedDropDateEnd
      displayedEtaStart
      displayedEtaEnd
    }
    internationalDetails {
      trackingUrl
      carrierStatus
      reasonCode
      carrierStatusDescription
      carrierStatusDate
      carrierStatusLocation
    }
    statusHistory {
      date: occurredAt
      status
      action
      isMilestone
    }
  }
}`;
/** The request body the page posts for one id. */
export const swftboxRequest = (number: string) => JSON.stringify({ operationName: 'OrderBySwftboxTracking',
  variables: { swftboxTracking: number }, query: SWFTBOX_QUERY });
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required|awswaf|captcha\.awswaf|acw_sc__v2/i;

/** One lookup as the page makes it. HTTP 200 is an answer and HTTP 400 a refused query; any other status is not an answer. */
async function readSwftbox(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(SWFTBOX_LOOKUP, {
    method: 'POST', signal, body: swftboxRequest(number),
    // The page names its portal on every request.
    headers: { Accept: '*/*', 'Content-Type': 'application/json', 'x-portal': 'TR', Origin: SWFTBOX_SITE, Referer: swftboxPage(number),
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: SWFTBOX_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status === 400) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseSwftboxReply(body, number);
}

export class SwftboxTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSwftboxNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readSwftbox(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'swftbox', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SwftboxTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'swftbox', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeSwftboxNumber(number))),
  };
};
