import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizePointpackNumber, notFoundPath, parsePointpackReply, POINTPACK_MAX_BYTES, PROVIDER, ROUTE } from './parser.js';

/** Pointpack's tracker, over HTTPS. */
export const ORIGIN = 'https://www.pointpack.pl';
export const PAGE = `${ORIGIN}/sledz-przesylke`;
const REFUSALS = [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429];

/** The tracking route for one number. */
export const lookupUrl = (number: string) => `${ORIGIN}${ROUTE}${number}`;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number asked for as the tracking page asks it. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    const { response, bytes } = await fetchBounded(lookupUrl(number), {
      signal,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', PointpackSourcePortal: 'POINTPACK_WEB',
        Referer: `${PAGE}/${number}`, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: POINTPACK_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: REFUSALS });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    if (response.status === 404) {
      const path = notFoundPath(decodeText(bytes, 'utf-8'));
      if (path === `${ROUTE}${number}`) {
        await this.confirmRoute(number, signal, Math.max(1, deadline - performance.now()));
        throw new NotFoundError(PROVIDER);
      }
      if (path?.startsWith(ROUTE)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
    }
    // Another 404, a redirect or a refusal is a moved or unavailable tracker, not a missing parcel.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parsePointpackReply(decodeText(bytes, 'utf-8'), number);
  }

  /**
   * Spring gives a missing route the same 404 body as an unknown number. The route answers OPTIONS with its
   * methods, a missing one with a 404, so only a route that takes GET makes the 404 a missing parcel.
   */
  private async confirmRoute(number: string, signal: AbortSignal, timeoutMs: number): Promise<void> {
    const { response } = await fetchBounded(lookupUrl(number), {
      method: 'OPTIONS', signal, headers: { 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: 64 * 1024, timeoutMs, redirect: 'manual',
      allowHttpStatuses: REFUSALS });
    const methods = (response.headers.get('allow') ?? '').toUpperCase().split(',').map((method) => method.trim());
    if (response.status !== 200 || !methods.includes('GET')) {
      throw new TransportError(PROVIDER, `${PROVIDER} tracking route is gone`, { status: response.status });
    }
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizePointpackNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'pointpack', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'pointpack', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizePointpackNumber(number))),
  };
};
