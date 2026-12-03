import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ALOHA_MAX_BYTES, normalizeAlohaNumber, parseAlohaReply, PROVIDER } from './parser.js';

/** Aloha Freight's customer portal, over HTTPS. */
export const PAGE = 'https://www.alohafreight.com/portal/';
export const LOOKUP = 'https://www.alohafreight.com/portal/ajax.php';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number as the portal's Quick Shipment Search posts it, with the fields its script adds to every call. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST',
      signal,
      headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest', Origin: 'https://www.alohafreight.com', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
      body: new URLSearchParams({ task: 'shipments/lookup', keyword: number, callback: 'shipmentLookup', uuid: 'web', version: '1.0' }).toString(),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: ALOHA_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // The search answers every number, an unknown one with its own error; a redirect, a refusal or a missing route is a moved service.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} portal is unavailable`, { status: response.status });
    return parseAlohaReply(decodeText(bytes, 'utf-8'), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAlohaNumber(raw);
    // A lookup that fails to reach the portal, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'aloha-freight', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'aloha-freight', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeAlohaNumber(number))),
  };
};
