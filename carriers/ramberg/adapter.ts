import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { parseRambergReply, PROVIDER, RAMBERG_MAX_BYTES, rambergQuery } from './parser.js';

/** Ramberg's tracker, over HTTPS. */
export const PAGE = 'https://www.ramberg.no/sporing/';
export const LOOKUP = 'https://www.ramberg.no/wp-content/themes/Ramberg/tracking.php';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number in its field of the tracking page's form, the other left empty, as the page posts it. */
  private async read(raw: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { field, number } = rambergQuery(raw);
    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST',
      signal,
      headers: { Accept: '*/*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest',
        Origin: 'https://www.ramberg.no', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
      body: new URLSearchParams({ sendnummer: field === 'sendnummer' ? number : '', kollinummer: field === 'kollinummer' ? number : '' }).toString(),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: RAMBERG_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    const body = decodeText(bytes, 'utf-8');
    // The tracker answers every number with JSON, an unknown one with its error; an HTML page, a redirect,
    // a refusal or a missing script is an unavailable tracker.
    if (response.status !== 200 || body.trimStart().startsWith('<')) {
      throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    }
    return parseRambergReply(body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    rambergQuery(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'ramberg', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(raw, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(raw, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'ramberg', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => rambergQuery(number))),
  };
};
