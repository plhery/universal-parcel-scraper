import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeSkynetFrNumber, parseSkynetFrPage, PROVIDER, SKYNET_FR_MAX_BYTES } from './parser.js';

export { normalizeSkynetFrNumber, parseSkynetFrPage } from './parser.js';
export { skynetFrStage } from './status.js';

/** The tracking page its home page's form opens, with the waybill and two empty reference fields. */
export const SKYNET_FR_PAGE = 'https://www.skynetfrance.fr/tracking.php';
export const skynetFrLookup = (number: string) =>
  `${SKYNET_FR_PAGE}?${new URLSearchParams({ par_awb: number, par_ref: '', par_ref_dest: '' })}`;

/** One lookup as a tracking link opens it, without a session. Only HTTP 200 is an answer. */
async function readSkynetFr(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(skynetFrLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: SKYNET_FR_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: response.status });
  return parseSkynetFrPage(decodeText(bytes, 'utf-8'), number);
}

export class SkynetFrTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSkynetFrNumber(raw);
    const options = { fetcher: this.options.fetcher, userAgent: this.options.userAgent };
    const read = (signal: AbortSignal, timeoutMs: number) => readSkynetFr(number, options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'skynet-fr', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SkynetFrTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'skynet-fr', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context) };
};
