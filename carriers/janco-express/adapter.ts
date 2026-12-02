import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { JANCO_MAX_BYTES, normalizeJancoNumber, parseJancoReply, PROVIDER } from './parser.js';

/** JANCO Express's tracker, over HTTPS. */
export const PAGE = 'https://track.jancoexpress.com/cargotracking_xp/itxp/xpop/xpordertrack';
export const LOOKUP = 'https://track.jancoexpress.com/cargotracking_xp/api/itcommon/general_sql';
// The stored query the tracking page names, backslash and all.
const QUERY = 'iteleo_sql\\d_sp_iteleo_single_cargo_track';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The order asked for alone, as the tracking page posts it. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const body = new URLSearchParams({ query_name: QUERY, query_json: JSON.stringify({ as_tracking_type: 'XPORDER', as_tracking_no: number }) });
    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST',
      signal,
      headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Origin: 'https://track.jancoexpress.com', Referer: `${PAGE}?as_order_no=${encodeURIComponent(number)}`, 'User-Agent': userAgentOf(this.options.userAgent) },
      body: body.toString(),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: JANCO_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // The query answers every number, an unknown one with an empty list; an error, a redirect or a refusal is a tracker out of service.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parseJancoReply(decodeText(bytes, 'utf-8'), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeJancoNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'janco-express', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'janco-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeJancoNumber(number))),
  };
};
