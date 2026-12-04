import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  normalizeTrailerBridgeNumber, parseTrailerBridgeReply, PROVIDER, referenceKinds, TRAILER_BRIDGE_MAX_BYTES, type ReferenceKind,
} from './parser.js';

/** QuickTrack, over HTTPS. */
export const PAGE = 'https://quicktrack.trailerbridge.com/';
export const LOOKUP = 'https://quicktrack.trailerbridge.com/DB/Submit';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The reference as one kind, in the address, as the page posts it with an empty body. */
  private async ask(number: string, kind: ReferenceKind, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const url = `${LOOKUP}?${new URLSearchParams({ inputKind: String(kind), value: number }).toString()}`;
    const { response, bytes } = await fetchBounded(url, {
      method: 'POST',
      signal,
      headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest',
        Origin: 'https://quicktrack.trailerbridge.com', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
      // The server refuses a POST without a length.
      body: '',
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: TRAILER_BRIDGE_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 411, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // QuickTrack answers every reference, an unknown one with its own message; a redirect, a refusal or a missing route is a moved service.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parseTrailerBridgeReply(decodeText(bytes, 'utf-8'), number, kind);
  }

  /** A number that can be a booking number is asked as one first, then as an equipment number. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const started = Date.now();
    const [first, ...rest] = referenceKinds(number);
    try {
      return await this.ask(number, first!, signal, timeoutMs);
    } catch (error) {
      if (!(error instanceof NotFoundError) || !rest.length) throw error;
      return this.ask(number, rest[0]!, signal, Math.max(1, timeoutMs - (Date.now() - started)));
    }
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeTrailerBridgeNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'trailer-bridge', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'trailer-bridge', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeTrailerBridgeNumber(number))),
  };
};
