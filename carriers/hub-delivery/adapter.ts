import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { trustingIntermediates } from '../../core/transport/intermediates.js';
import { DIGICERT_GLOBAL_G2_CA1 } from '../diakinisis/certificate.js';
import { HUB_MAX_BYTES, normalizeHubNumber, parseHubReply, PROVIDER } from './parser.js';

/** HUB Delivery's web tracking, over HTTPS on its tracking server's own port. */
export const PAGE = 'https://www.hubdelivery.com/HubDelivery/PackageTracking.html';
export const LOOKUP = 'https://podtracking.hubdelivery.com:3000/GetSearchInfo';
// The tracking server sends its certificate without DigiCert's intermediate, which Node does not fetch itself.
const trusting = trustingIntermediates([DIGICERT_GLOBAL_G2_CA1]);

class Tracker {
  readonly #fetcher: typeof fetch;

  /** The tracker is read trusting the intermediate its certificate needs, over the global fetch or a host's own fetcher. */
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    this.#fetcher = trusting(options.fetcher);
  }

  /** The number asked for alone, as the tracking page asks. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}?searchfor=${encodeURIComponent(number)}`, {
      signal,
      headers: { Accept: '*/*', Origin: 'https://www.hubdelivery.com', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.#fetcher, maxBytes: HUB_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // The route answers every number, an unknown one with its own error code; a redirect, a refusal or a missing route is a moved service.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parseHubReply(decodeText(bytes, 'utf-8'), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeHubNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'hub-delivery', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'hub-delivery', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeHubNumber(number))),
  };
};
