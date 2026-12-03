import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeOnlineWorldwideNumber, ONLINE_WORLDWIDE_MAX_BYTES, parseOnlineWorldwideReply, PROVIDER } from './parser.js';

export { normalizeOnlineWorldwideNumber, parseOnlineWorldwideReply } from './parser.js';

/** Online Worldwide's cargo tracking page, and the endpoint on the same site its script asks. */
export const PAGE = 'https://www.online56.com.cn/cargo-tracking/';
export const LOOKUP = 'https://www.online56.com.cn/k5_api.php';
const BLOCK = /<html|captcha|access denied|cloudflare|安全验证/i;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}?bill_no=${encodeURIComponent(number)}`, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json, text/javascript, */*', 'X-Requested-With': 'XMLHttpRequest', Referer: PAGE,
        'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: ONLINE_WORLDWIDE_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    const body = decodeText(bytes, 'utf-8');
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    if (response.status === 403 && BLOCK.test(body.slice(0, 4000))) throw new ChallengeError(PROVIDER, 'Online Worldwide answered with a block page');
    // The endpoint answers every number with HTTP 200; a redirect, a refusal or a missing route is a moved service.
    if (response.status !== 200) throw new TransportError(PROVIDER, 'Online Worldwide tracking is unavailable', { status: response.status });
    if (!body.trimStart().startsWith('{')) {
      if (BLOCK.test(body.slice(0, 4000))) throw new ChallengeError(PROVIDER, 'Online Worldwide answered with a block page');
      throw new SchemaError(PROVIDER, 'Online Worldwide answered with a page instead of its tracking reply');
    }
    return parseOnlineWorldwideReply(body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeOnlineWorldwideNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeOnlineWorldwideNumber(number))),
  };
};
