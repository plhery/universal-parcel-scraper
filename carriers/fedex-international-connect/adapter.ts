import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { CARRIER, FIC_MAX_BYTES, normalizeFicNumber, normalizeFicQuery, parseFic, PROVIDER } from './parser.js';

// FIC posts its arrival at the destination hub ahead of the flight, as an arrival time: one at Montreal came out
// eighteen minutes before its own clock there. The shared dating refuses a clock more than five minutes after the read,
// which left that row to a provider's guess, five hours out. This row alone keeps its place's clock up to half an hour
// ahead; every other row, FIC's included, keeps the shared limit.
const POSTED_AHEAD = /^ARRIVAL AT DESTINATION HUB$/i;
const POSTED_AHEAD_MS = 30 * 60_000;

/** The result with FIC's arrivals at the destination hub dated on their place's clock, when posted ahead of `readAt`. */
export function datePostedArrivals(result: CarrierResult, readAt: number): CarrierResult {
  const events = result.events ?? [];
  const posted = (event: CarrierEvent) => !event.time && POSTED_AHEAD.test(event.description ?? '');
  if (!events.some(posted)) return result;
  const dated = dateLocalClocks(CARRIER, result, readAt + POSTED_AHEAD_MS).events ?? [];
  return { ...result, events: events.map((event, at) => posted(event) ? dated[at] ?? event : event) };
}

/** FIC's tracker, which opens one parcel from its query. */
export const FIC_TRACKER = 'https://fictracking.fedex.com/';

export class FicTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeFicQuery(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { bytes } = await fetchBounded(`${FIC_TRACKER}?MyFICNumber=${number}`, {
        headers: { Accept: 'text/html', 'User-Agent': userAgentOf(this.options.userAgent) }, signal,
      }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: FIC_MAX_BYTES, fetcher: this.options.fetcher });
      return datePostedArrivals(parseFic(decodeText(bytes), number), Date.now());
    };
    // A read that fails to reach the site, or hangs, gets one more: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new FicTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeFicNumber(number))),
  };
};
