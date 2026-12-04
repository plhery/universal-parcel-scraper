import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeWpxNumber, PAGE_SIZE, parseWpxReply, PROVIDER, searchWindow, WPX_MAX_BYTES } from './parser.js';

/** WPX's tenant of CXT Software's RapidShip portal, over HTTPS. */
export const ORIGIN = 'https://01000.cxtsoftware.net';
export const PAGE = `${ORIGIN}/rapidship/`;
export const LOOKUP = `${ORIGIN}/CxtWebService/CXTWCF.svc/v2/Shipments/Summaries`;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number asked for as the Quick Track page asks, alone, over the last 60 days of orders. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const query = new URLSearchParams({ trackingType: 'TRACKING', ...searchWindow(new Date()),
      pageNum: '1', pageSize: String(PAGE_SIZE) });
    const { response, bytes } = await fetchBounded(`${LOOKUP}?${query}`, {
      method: 'POST',
      signal,
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json', CallingApplication: 'Rapidship',
        Origin: ORIGIN, Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
      },
      body: JSON.stringify(number),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: WPX_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // A refused search answers 400 with its error, which the parser reads as inconclusive. A redirect, a sign-in
    // or a missing route is a moved service, not a missing parcel.
    if (response.status !== 200 && response.status !== 400) {
      throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    }
    return parseWpxReply(decodeText(bytes, 'utf-8'), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeWpxNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'wpx', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'wpx', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeWpxNumber(number))),
  };
};
