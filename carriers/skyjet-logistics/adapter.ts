import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isPostdhChallenge, postdhForm } from '../zsda56/postdh.js';
import { CARRIER, SKYJET_LOGISTICS_MAX_BYTES, normalizeSkyjetLogisticsNumber, parseSkyjetLogistics, PROVIDER } from './parser.js';

export { normalizeSkyjetLogisticsNumber, parseSkyjetLogistics } from './parser.js';

/** The page the home page's tracking form posts to, on the shared consolidation site software. */
export const SKYJET_LOGISTICS_LOOKUP = 'https://www.skyjet.ltd/postdh.php';
const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 15_000;

export class SkyjetLogisticsTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    // The number alone; the page needs no account, and the session cookie it sets is not needed.
    const { response, bytes } = await fetchBounded(SKYJET_LOGISTICS_LOOKUP, {
      method: 'POST', signal, body: postdhForm(number), headers: {
        Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://www.skyjet.ltd', Referer: 'https://www.skyjet.ltd/postdh.php', 'User-Agent': userAgentOf(this.options.userAgent),
      },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: SKYJET_LOGISTICS_MAX_BYTES,
      timeoutMs: Math.max(1, Math.floor(timeoutMs)), redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 410] });
    // An unknown number is HTTP 200 too; anything else is a moved route, a refusal or a browser check.
    if (response.status !== 200) {
      if (response.status === 403 && isPostdhChallenge(decodeText(bytes))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
      throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
    }
    return parseSkyjetLogistics(decodeText(bytes), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSkyjetLogisticsNumber(raw);
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SkyjetLogisticsTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSkyjetLogisticsNumber(number))),
  };
};
