import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { paused } from '../../core/runner/pause.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { BLUESKY_MAX_BYTES, normalizeBlueskyNumber, parseBlueskyReply, PROVIDER, readBlueskyPage, readBlueskyPoll } from './parser.js';

/** BlueSky Parcel's tracker, over HTTPS. */
export const PAGE = 'https://blueskyparcel.com/tracking/';
/** The page polls every two seconds; the first poll comes a little sooner, since an unknown number is ready in about one. */
export const POLL_INTERVAL_MS = 2_000;
const FIRST_POLL_MS = 1_000;
// A single request, page or poll, never takes more than this.
const REQUEST_MS = 10_000;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async get(url: string, accept: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
    const { response, bytes } = await fetchBounded(url, {
      signal,
      headers: { Accept: accept, Referer: 'https://blueskyparcel.com/tracking', 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: BLUESKY_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 409, 410, 419, 429] });
    // The site allows 120 requests a minute.
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // The routes answer every number; a redirect, a refusal or a missing route is a moved service, not a missing parcel.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return decodeText(bytes, 'utf-8');
  }

  /**
   * The number asked for alone on the tracking page, which starts the lookup, then polled as the page polls
   * until the tracker answers or the time runs out.
   */
  private async read(number: string, signal: AbortSignal, remainingMs: number, firstMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + remainingMs;
    const left = () => Math.floor(deadline - performance.now());
    const path = `${PAGE}${encodeURIComponent(number)}`;
    let reply = readBlueskyPage(await this.get(path, 'text/html,application/xhtml+xml', signal, Math.min(firstMs, REQUEST_MS)), number);
    for (let wait = FIRST_POLL_MS; !reply; wait = POLL_INTERVAL_MS) {
      if (left() <= wait + 1 || !await paused(wait, signal)) {
        signal.throwIfAborted();
        throw new BudgetExceededError(PROVIDER, remainingMs);
      }
      reply = readBlueskyPoll(await this.get(`${path}/poll`, 'application/json', signal, Math.max(1, Math.min(left(), REQUEST_MS))));
    }
    return parseBlueskyReply(reply, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeBlueskyNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first page request gets half of the
    // budget, and the polls the rest of it.
    return runSteps({ carrier: 'bluesky-parcel', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, remainingMs, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'bluesky-parcel', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeBlueskyNumber(number))),
  };
};
