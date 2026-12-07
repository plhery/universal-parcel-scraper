import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { SEVEN_HOURS_HOST } from '../../core/catalog/urls.js';
import {
  ChallengeError, IndeterminateError, InputRequiredError, MaintenanceError, NotFoundError, RateLimitedError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import {
  CARRIER, isSevenHoursBlocked, parseSevenHours, PROVIDER, SEVEN_HOURS_APPLICATION_ID, SEVEN_HOURS_LOOKUP, SEVEN_HOURS_MAX_BYTES,
  sevenHoursJson, sevenHoursNotFound, sevenHoursOrderId, sevenHoursRateLimited,
} from './parser.js';

export { normalizeSevenHoursNumber, parseSevenHours, SEVEN_HOURS_LOOKUP, sevenHoursOrderId } from './parser.js';

const REDIRECTS = [301, 302, 303, 307, 308];
const JSON_TYPE = /^application\/json\b/i;
const DEFAULT_BUDGET_MS = 15_000;
const PAGE = `https://${SEVEN_HOURS_HOST}/tracking/`;

export class SevenHoursTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The request the tracking page's script makes, in English. No session, token or CAPTCHA. */
  private async read(order: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(SEVEN_HOURS_LOOKUP, {
      method: 'POST', signal, body: JSON.stringify({ objectId: order, language: 'en' }),
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json', Origin: `https://${SEVEN_HOURS_HOST}`,
        Referer: `${PAGE}?objectId=${encodeURIComponent(order)}`, 'User-Agent': userAgentOf(this.options.userAgent),
        'X-Parse-Application-Id': SEVEN_HOURS_APPLICATION_ID,
      },
    }, {
      provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: SEVEN_HOURS_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 400, 401, 403, 404, 410, 503],
    });
    const { status } = response;
    const body = decodeText(bytes);
    const json = JSON_TYPE.test(response.headers.get('content-type') ?? '');
    if (status === 401 || status === 403 || status === 503) {
      if (isSevenHoursBlocked(body)) throw new ChallengeError(PROVIDER, '7 Hours Express answered with a browser check', { status });
      // The service refuses a request without the page's application id with `{"error":"unauthorized"}`.
      if (status !== 503) throw new ChallengeError(PROVIDER, '7 Hours Express refused the lookup', { status, reason: 'api_denied' });
      throw new MaintenanceError(PROVIDER, undefined, { status });
    }
    if (status === 400 && json) {
      // The cloud function refuses an id it holds no order under, in any letter case, with its own
      // wording. Any other refusal leaves the answer open.
      const payload = sevenHoursJson(body);
      if (sevenHoursNotFound(payload)) throw new NotFoundError(PROVIDER, '7 Hours Express has no order under this link');
      if (sevenHoursRateLimited(payload)) {
        throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')), undefined, { status });
      }
      throw new IndeterminateError(PROVIDER, '7 Hours Express did not complete the lookup', { status });
    }
    // A redirect, a missing route or a 400 without the service's JSON is a moved tracker.
    if (status !== 200) throw new TransportError(PROVIDER, '7 Hours Express tracking is unavailable', { status });
    if (!json) {
      if (isSevenHoursBlocked(body)) throw new ChallengeError(PROVIDER, '7 Hours Express answered with a browser check', { status });
      throw new SchemaError(PROVIDER, '7 Hours Express answered with a page instead of its order reply');
    }
    return parseSevenHours(sevenHoursJson(body), order);
  }

  async fetch(raw: string, trackingUrl: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const order = sevenHoursOrderId(trackingUrl, raw);
    // A read that fails to reach the service, or hangs, is sent once more: the first try gets half
    // of the budget. An HTTP status or a reply is never sent again.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(order, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(order, signal, remainingMs)),
    ]);
  }
}

// No recognition: no detection rule offers 7 Hours Express for a number, and the lookup needs the link.
export const adapter: AdapterFactory = (environment) => {
  const tracker = new SevenHoursTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => {
      // The tracking number holds the id in capitals, which the service does not know: only the link keeps its case.
      if (!input.trackingUrl) throw new InputRequiredError(PROVIDER, 'trackingUrl', '7 Hours Express requires the tracking link, which keeps the order id’s letter case');
      return tracker.fetch(input.number, input.trackingUrl, context);
    },
  };
};
