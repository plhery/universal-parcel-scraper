import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeTinypackGuia, parseTinypackReply, PROVIDER, TINYPACK_MAX_BYTES, tinypackQuery } from './parser.js';

/** TinyPack's tracker, over HTTPS. */
export const PAGE = 'https://tinypack.mx/rastreo';
export const LOOKUP = 'https://api-portal.tinypack.mx/publicos/servicios/rastreo-cp-cyd';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The guía asked for alone, as the tracking page asks. */
  private async read(guia: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}?TramaDeCPoEmbarque=${encodeURIComponent(tinypackQuery(guia))}`, {
      signal,
      headers: { Accept: 'application/json, text/plain, */*', Origin: 'https://tinypack.mx', Referer: `${PAGE}?codigo=${guia}`,
        'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: TINYPACK_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    // The service announces a rate limit of two requests in its headers.
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // An unknown guía is a 404 with the tracker's error row; a redirect, a refusal or a missing route is a moved service.
    if (response.status !== 200 && response.status !== 404) {
      throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    }
    return parseTinypackReply(decodeText(bytes, 'utf-8'), guia, response.status);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const guia = normalizeTinypackGuia(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'tinypack', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(guia, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(guia, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'tinypack', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeTinypackGuia(number))),
  };
};
