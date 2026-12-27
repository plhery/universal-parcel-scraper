import makeFetchCookie from 'fetch-cookie';
import { CookieJar } from 'tough-cookie';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizePiggyNumber, parsePiggy, PIGGY_MAX_BYTES, PROVIDER, readPiggyToken } from './parser.js';

export const PAGE = 'https://piggyexp.com/track';
export const LOOKUP = 'https://piggyexp.com/track/query';
const REFUSALS = [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 419, 429];

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The page's session and token, then the number alone, as the page's form sends it. */
  private async read(number: string, signal: AbortSignal, budgetMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + budgetMs;
    const fetcher = makeFetchCookie(this.options.fetcher ?? fetch, new CookieJar());
    const request = async (url: string, init: RequestInit) => {
      const { response, bytes } = await fetchBounded(url, { ...init, signal, headers: { 'User-Agent': userAgentOf(this.options.userAgent), ...init.headers } }, {
        provider: PROVIDER, fetcher, maxBytes: PIGGY_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(deadline - performance.now())),
        redirect: 'manual', allowHttpStatuses: REFUSALS });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      // The tracker answers every number with HTTP 200: a redirect, a refused token (419) or a missing route says nothing of a parcel.
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
      return decodeText(bytes, 'utf-8');
    };
    const token = readPiggyToken(await request(PAGE, { headers: { Accept: 'text/html' } }));
    return parsePiggy(await request(LOOKUP, {
      method: 'POST',
      headers: { Accept: 'text/html, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest', Origin: new URL(PAGE).origin, Referer: PAGE },
      body: new URLSearchParams({ _token: token, tracking: number }).toString(),
    }));
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizePiggyNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, starts once more with a session of its own.
    return runSteps({ carrier: 'piggy-express', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'piggy-express', recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context) };
};
