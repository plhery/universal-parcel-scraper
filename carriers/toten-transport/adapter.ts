import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { parseTotenReply, PROVIDER, TOTEN_MAX_BYTES, totenQuery, type TotenQuery } from './parser.js';

/** Toten Transport's tracker, over HTTPS. */
export const PAGE = 'https://sporing.toten-transport.no/';
export const LOOKUP = 'https://sporing.toten-transport.no/api.php';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number with the type its prefix gives, as the tracking page asks for it. */
  private async read(query: TotenQuery, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const url = `${LOOKUP}?${new URLSearchParams({ type: query.type, number: query.number })}`;
    const { response, bytes } = await fetchBounded(url, {
      signal,
      headers: { Accept: '*/*', Referer: `${PAGE}?${query.type}=${encodeURIComponent(query.number)}`, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: TOTEN_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    const body = decodeText(bytes, 'utf-8');
    // The tracker answers an unknown number, or a type it does not take, with its JSON error; the host's own
    // 403 and 404 pages, a redirect or a refusal are an unavailable tracker.
    const worded = (response.status === 404 || response.status === 400) && body.trimStart().startsWith('{');
    if (response.status !== 200 && !worded) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parseTotenReply(body);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const query = totenQuery(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'toten-transport', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(query, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(query, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'toten-transport', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => totenQuery(number))),
  };
};
