import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { FAST_EST_MAX_BYTES, normalizeFastEstNumber, parseFastEstPage, PROVIDER } from './parser.js';

/** Transitpoint's order page, over HTTPS. */
export const LOOKUP = 'https://transitpoint.us/tracking';
/**
 * Fast.Est's accounts on Transitpoint. 137 holds its own references, FAST and seven digits, as the archived sample
 * shows; 67, in Unieuro's colours, is the one Fast.Est's site's tracking form opens.
 */
export const OWN_ACCOUNT = 137;
export const FORM_ACCOUNT = 67;
const OWN_REFERENCE = /^FAST\d+$/;

/** The accounts to ask, the one a reference's shape points to first. */
export function accountsFor(number: string): readonly number[] {
  return OWN_REFERENCE.test(number) ? [OWN_ACCOUNT, FORM_ACCOUNT] : [FORM_ACCOUNT, OWN_ACCOUNT];
}

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The order page of one account. */
  private async page(account: number, number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}/${account}/${encodeURIComponent(number)}`, {
      signal,
      headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'it-IT,it;q=0.9', 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: FAST_EST_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // The page answers every reference, an unknown one with a notice; a redirect, a refusal or a missing page is a moved service.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parseFastEstPage(decodeText(bytes, 'utf-8'), number);
  }

  /** Each account in turn until one holds the reference; not found only when none does. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    for (const account of accountsFor(number)) {
      try {
        return await this.page(account, number, signal, Math.max(1, deadline - performance.now()));
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error;
      }
    }
    throw new NotFoundError(PROVIDER);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeFastEstNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'fast-est', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'fast-est', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeFastEstNumber(number))),
  };
};
