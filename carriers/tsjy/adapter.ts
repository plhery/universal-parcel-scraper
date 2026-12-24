import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { normalizeTsjyNumber, parseTsjy, PROVIDER, TSJY_MAX_BYTES, withTsjyCard } from './parser.js';

/** The lookup the order search on www.tsjy56.com makes for each number's history. */
export const TSJY_API = 'https://www.tsjy56.com/oms/api/v1/public/track/query';
/** The lookup of the phone page's order card: the destination country and the channel, without the history. */
export const TSJY_CARD = 'https://www.tsjy56.com/oms/api/v1/public/order/query';
// The card is optional: its request gets a short bound and never the order's whole budget.
const CARD_TIMEOUT_MS = 3_000;
const REDIRECTS = [301, 302, 303, 307, 308];
const CHALLENGE = /captcha|cf-turnstile|_cf_chl_opt|<title>\s*(?:Just a moment|Attention Required|安全验证|滑动验证|验证码)/i;

export class TsjyTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** `detailed` false asks for the history only, enough to tell whether TSJY knows the order. */
  async fetch(raw: string, context: TrackingContext = {}, detailed = true): Promise<CarrierResult> {
    const number = normalizeTsjyNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const deadline = performance.now() + timeoutMs;
      const { response, bytes } = await fetchBounded(TSJY_API, this.request(number, signal), { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        maxBytes: TSJY_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 404, 410] });
      if (REDIRECTS.includes(response.status)) throw new TransportError(PROVIDER, 'TSJY redirected its tracking lookup');
      // The route answers every number; a missing route is a moved service, not a missing order.
      if (!response.ok) throw new TransportError(PROVIDER, 'TSJY tracking lookup is unavailable');
      const body = decodeText(bytes);
      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch (cause) {
        if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'TSJY answered with a browser check', { cause });
        throw new SchemaError(PROVIDER, 'TSJY returned a reply that is not JSON', { cause });
      }
      const result = parseTsjy(payload, number);
      return detailed ? this.withCard(result, number, signal, Math.min(CARD_TIMEOUT_MS, Math.floor((deadline - performance.now()) / 2))) : result;
    };
    // A request that fails to reach TSJY, or hangs, gets one more try: the
    // first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'tsjy', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }

  private request(number: string, signal: AbortSignal): RequestInit {
    return { method: 'POST', signal, headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
    }, body: JSON.stringify({ nos: [number] }) };
  }

  /** The history stands without the card: only a cancellation ends the lookup. */
  private async withCard(result: CarrierResult, number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    if (timeoutMs < 100) return result;
    try {
      const { bytes } = await fetchBounded(TSJY_CARD, this.request(number, signal),
        { provider: PROVIDER, timeoutMs, maxBytes: TSJY_MAX_BYTES, redirect: 'error', fetcher: this.options.fetcher });
      return withTsjyCard(result, parseJsonBytes(bytes, PROVIDER), number);
    } catch {
      signal.throwIfAborted();
      return result;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TsjyTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'tsjy', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context, false),
      () => accepted(() => normalizeTsjyNumber(number))),
  };
};
