import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, isYiluyzChallenge, normalizeYiluyzNumber, parseYiluyz, PROVIDER, YILUYZ_MAX_BYTES, YILUYZ_SELECT } from './parser.js';

export { normalizeYiluyzNumber, parseYiluyz } from './parser.js';

const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 20_000;

/** The page the home page's box opens for a waybill. */
export function yiluyzLookupUrl(number: string): string {
  return `${YILUYZ_SELECT}?${new URLSearchParams({ num: number })}`;
}

export class YiluyzTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    // The number alone, with no session or account: the home page's picture code guards its box, not this page.
    const { response, bytes } = await fetchBounded(yiluyzLookupUrl(number), {
      signal, headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: YILUYZ_MAX_BYTES,
      timeoutMs: Math.max(1, Math.floor(timeoutMs)), redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 405, 410] });
    // An unknown waybill is HTTP 200 too; anything else is a moved page, a refusal or a browser check.
    if (response.status !== 200) {
      if ([403, 405].includes(response.status) && isYiluyzChallenge(decodeText(bytes))) {
        throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
      }
      throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: response.status });
    }
    // The page is UTF-8, as its header and its meta tag say.
    return parseYiluyz(decodeText(bytes).replace(/^\uFEFF/, ''), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYiluyzNumber(raw);
    // A request that fails to reach the page, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YiluyzTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeYiluyzNumber(number))),
  };
};
