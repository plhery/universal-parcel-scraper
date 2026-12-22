import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError, carrierErrorKind } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { EPAKA_MAX_BYTES, EPAKA_PAGE_MAX_BYTES, isEpakaChallenge, isEpakaOrderNumber, normalizeEpakaNumber, parseEpakaPage, parseEpakaReply,
  PROVIDER } from './parser.js';

/** epaka.pl's tracking page, and its public REST API for when the page does not answer. */
export const PAGE = 'https://www.epaka.pl/sledzenie-przesylek';
export const LOOKUP = 'https://api.epaka.pl/v1/tracking';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The page of one order number or waybill, as epaka's own links open it. */
  private async readPage(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${PAGE}/${encodeURIComponent(number)}`, {
      signal,
      headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'pl', 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: EPAKA_PAGE_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 403, 429, 503] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    const body = decodeText(bytes, 'utf-8');
    if ((response.status === 403 || response.status === 503) && isEpakaChallenge(body)) {
      throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    }
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: response.status });
    return parseEpakaPage(body, number);
  }

  /** The waybill asked for alone, without a courier: the API finds the courier of the order. */
  private async readApi(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}?${new URLSearchParams({ labelNumber: number })}`, {
      signal,
      // The API refuses a request without a JSON content type, even without a body.
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: EPAKA_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 415, 429, 503] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    const body = decodeText(bytes, 'utf-8');
    if ((response.status === 403 || response.status === 503) && isEpakaChallenge(body)) {
      throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    }
    // 404 and 400 are the API's answers about the waybill; a redirect, a sign-in or a refused request is a moved service.
    if (![200, 400, 404].includes(response.status)) {
      throw new TransportError(PROVIDER, `${PROVIDER} tracking API is unavailable`, { status: response.status });
    }
    return parseEpakaReply(body, number, response.status);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeEpakaNumber(raw);
    // A lookup that fails to reach the page, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'epaka', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.readPage(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.readPage(number, signal, firstAttemptMs(remainingMs))),
      { id: 'api', enabled: !isEpakaOrderNumber(number), recovers: (error) => ['challenge', 'transport'].includes(carrierErrorKind(error) ?? ''),
        run: ({ signal, remainingMs }) => this.readApi(number, signal, remainingMs) },
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'epaka', recordsSteps: true, steps: ['direct', 'retry', 'api'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeEpakaNumber(number))),
  };
};
