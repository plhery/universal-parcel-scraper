import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { InvalidInputError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep, withNetworkRetry } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { FASTTRACK_MAX_BYTES, normalizeFastTrackNumber, parseFastTrackReply, PROVIDER } from './parser.js';

/** Fast Track's tracking page and its two services, over HTTPS. */
export const PAGE = 'https://fasttrack.com.ar/tracking/';
export const SERVICES = {
  nacional: 'https://fasttrack.com.ar/wp-json/package-tracker/v1/nacional',
  internacional: 'https://fasttrack.com.ar/wp-json/package-tracker/v1/internacional',
} as const;
export type FastTrackService = keyof typeof SERVICES;
const DEFAULT_BUDGET_MS = 20_000;

export class FastTrackTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** One service's answer for the code, asked as the tracking page asks it. */
  async read(number: string, service: FastTrackService, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${SERVICES[service]}?code=${encodeURIComponent(number)}`, {
      signal,
      headers: { Accept: 'application/json, */*', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: FASTTRACK_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503, 504] });
    const body = decodeText(bytes, 'utf-8');
    // The site allows a few lookups a minute, its two services together.
    if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
    // The services check the code before they look it up.
    if (response.status === 400 && /"rest_invalid_param"/.test(body)) {
      throw new InvalidInputError(PROVIDER, `${PROVIDER} refused the code's layout`);
    }
    // A service that fails, as the international one does on every code it does not hold, says nothing about the
    // parcel; a redirect, a refusal or a missing route is a moved tracker.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} ${service} tracker is unavailable`, { status: response.status });
    return parseFastTrackReply(body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeFastTrackNumber(raw);
    // The national service first, the form's default: a read that fails to reach it, or hangs, is sent once more,
    // the first try getting half of the budget. A code it does not hold is asked of the international service,
    // which gets one more try the same way.
    return runSteps({ carrier: 'fasttrack-ar', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, 'nacional', signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, 'nacional', signal, remainingMs)),
      { id: 'international', recovers: (error) => error instanceof NotFoundError,
        run: ({ signal, remainingMs }) => {
          const deadline = performance.now() + remainingMs;
          return withNetworkRetry({ signal, remainingMs: () => deadline - performance.now() },
            (timeoutMs) => this.read(number, 'internacional', signal, timeoutMs));
        } },
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new FastTrackTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'fasttrack-ar', recordsSteps: true, steps: ['direct', 'retry', 'international'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeFastTrackNumber(number))),
  };
};
