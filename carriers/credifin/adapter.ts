import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CREDIFIN_MAX_BYTES, credifinParties, isCredifinMissing, normalizeCredifinNumber, parseCredifinEvents, parseCredifinShipment,
  PROVIDER } from './parser.js';

/** Credifin's tracker, over HTTPS. */
export const PAGE = 'https://credifin.com.ar/seguimiento/';
export const API = 'https://thegroup.credifin.com.ar/public/api';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async get(url: string, signal: AbortSignal, timeoutMs: number): Promise<{ status: number; body: string }> {
    const { response, bytes } = await fetchBounded(url, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', Origin: 'https://credifin.com.ar',
        Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: CREDIFIN_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    return { status: response.status, body: decodeText(bytes, 'utf-8') };
  }

  /** The shipment, then its package's events, as the tracking page asks them. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = Date.now() + timeoutMs;
    const shipment = await this.get(`${API}/guia/${number}`, signal, timeoutMs);
    // An unknown number answers 404 with the tracker's own wording; a 404 without it is a moved route.
    if (shipment.status === 404 && isCredifinMissing(shipment.body)) throw new NotFoundError(PROVIDER);
    if (shipment.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: shipment.status });
    const label = parseCredifinShipment(shipment.body, number);
    const history = await this.get(`${API}/seguimiento/${label}`, signal, Math.max(1, deadline - Date.now()));
    if (history.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: history.status });
    return { ...parseCredifinEvents(history.body, label), ...credifinParties(shipment.body) };
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCredifinNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'credifin', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'credifin', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeCredifinNumber(number))),
  };
};
