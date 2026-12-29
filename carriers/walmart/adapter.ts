import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { walmartRequestNumber } from './number.js';
import { parseWalmart, PROVIDER } from './parser.js';

/** The service behind Walmart's guest tracking page, which answers a parcel's number alone. */
export const WALMART_API = 'https://www.walmart.com/api/tracking';
const MAX_BYTES = 1024 * 1024;
const DEFAULT_BUDGET_MS = 20_000;
/** Walmart's own code for a number its tracker doesn't hold, and for a fault. */
const NO_ANSWER = 520;
/** The site's robot check, served in place of the JSON or behind a redirect to `/blocked`. */
const BLOCKED = /px-captcha|captcha\.px-cdn\.net|<title>\s*(?:Robot or human|Access Denied)/i;

export class WalmartTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${WALMART_API}?${new URLSearchParams({ trackingId: number, language: 'en' })}`, {
      signal, headers: { Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [301, 302, 303, 307, 308, 403, 412, NO_ANSWER] });
    const { status } = response;
    if (status === 403 || status === 412 || /\/blocked\b/.test(response.headers.get('location') ?? '')
      || BLOCKED.test(decodeText(bytes.subarray(0, 64_000)))) throw new ChallengeError(PROVIDER, 'Walmart answered with its robot check', { status });
    if (status >= 300 && status < 400) throw new TransportError(PROVIDER, 'Walmart moved its tracking service', { status });
    if (status === NO_ANSWER) throw new IndeterminateError(PROVIDER, 'Walmart gives a number it does not hold and a fault the same answer', { status });
    return parseWalmart(parseJsonBytes(bytes, PROVIDER), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = walmartRequestNumber(raw);
    // A read that fails to reach Walmart, or hangs, gets one more: the first gets half of the budget.
    return runSteps({ carrier: 'walmart', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new WalmartTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'walmart', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => walmartRequestNumber(number))),
  };
};
