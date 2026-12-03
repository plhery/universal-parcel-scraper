import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeTuffnellsNumber, parseTuffnellsReply, PROVIDER, TUFFNELLS_MAX_BYTES } from './parser.js';

/** Tuffnells' tracking page and the Supabase function it asks, over HTTPS. */
export const PAGE = 'https://www.tuffnells.co.uk/track';
export const LOOKUP = 'https://okslyuuaitthxhpzgyiz.supabase.co/functions/v1/track';
/**
 * The project's public anon key, which the site's script gives every visitor and sends with every
 * call to its functions. A rotated key gets HTTP 401 from the gateway: an unavailable tracker.
 */
export const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9rc2x5dXVhaXR0aHhocHpneWl6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODg4NzAxMzQsImV4cCI6MjEwNDQ0NjEzNH0._AE6wYUxZmU0JuFzVBuikXrEszvQOB4asNNsmu45KFQ'; // gitleaks:allow

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number asked for, as the tracking page posts it. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST',
      signal,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}`,
        Origin: 'https://www.tuffnells.co.uk', Referer: `${PAGE}/${encodeURIComponent(number)}`, 'User-Agent': userAgentOf(this.options.userAgent) },
      body: JSON.stringify({ trackingNumber: number }),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: TUFFNELLS_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 503] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // A redirect or a refused method is a moved service, not a missing parcel.
    if ((response.status >= 300 && response.status < 400) || response.status === 405 || response.status === 410) {
      throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    }
    // The rest the parser tells apart: a browser check, an unknown number, a refused key or a consignment.
    return parseTuffnellsReply(decodeText(bytes, 'utf-8'), number, response.status);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeTuffnellsNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'tuffnells', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'tuffnells', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeTuffnellsNumber(number))),
  };
};
