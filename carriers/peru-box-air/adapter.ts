import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, MaintenanceError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { normalizePeruBoxAirNumber, PERU_BOX_AIR_MAX_BYTES, parsePeruBoxAirReply, PROVIDER } from './parser.js';

export { normalizePeruBoxAirNumber, parsePeruBoxAirReply } from './parser.js';

/** Perú Box Air's tracking page, and the site Powersys's tracking service knows it by. */
export const PAGE = 'https://www.peruboxair.pe/seguimiento-de-envios/';
export const SITE = 'www.peruboxair.pe';
export const LOOKUP = `https://api.powersys.com.pe/api/v1/tracking/${SITE}`;
const REDIRECTS = [301, 302, 303, 307, 308];

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The guide asked alone, as Powersys's tracking widget asks it from the courier's site. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}/${encodeURIComponent(number)}`, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json', Origin: 'https://www.peruboxair.pe', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: PERU_BOX_AIR_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [...REDIRECTS, 400, 401, 403, 404, 405, 410, 429, 503] });
    const { status, headers } = response;
    // Sixty requests every fifteen minutes; the reply says when the window resets.
    if (status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(headers.get('retry-after') ?? headers.get('ratelimit-reset')));
    if (status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the lookup`, { status });
    if (status === 503) throw new MaintenanceError(PROVIDER, undefined, { status });
    // The service answers every guide of the site with HTTP 200, an unknown one included; a 404 is a site it no longer
    // serves or a moved route, and a redirect or another status an unavailable service, never a missing guide.
    if (status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking is unavailable`, { status });
    return parsePeruBoxAirReply(decodeText(bytes, 'utf-8'), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizePeruBoxAirNumber(raw);
    // The service is slow to answer a guide it does not hold, so a lookup gets a minute. One that fails to reach the
    // service, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'peru-box-air', budgetMs: context.budgetMs ?? 60_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'peru-box-air', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizePeruBoxAirNumber(number))),
  };
};
