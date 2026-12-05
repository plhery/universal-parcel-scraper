import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, DOORDASH_MAX_BYTES, normalizeDoorDashNumber, parseDoorDash, PROVIDER } from './parser.js';

export { normalizeDoorDashNumber, parseDoorDash } from './parser.js';

/** The order page DoorDash's tracking links open, which renders the order's status on the server. */
export const DOORDASH_TRACKING = 'https://www.doordash.com/orders/drive';
// Cloudflare's checks, which answer the site's JSON gateway and could answer the page too.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required|captcha/i;
const DEFAULT_BUDGET_MS = 20_000;

export const doorDashTrackingUrl = (number: string): string => `${DOORDASH_TRACKING}?trackingNumber=${encodeURIComponent(number)}`;

export class DoorDashTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    // The page alone, as a recipient opens the link: no session, cookie or account.
    const { response, bytes } = await fetchBounded(doorDashTrackingUrl(number), { method: 'GET', signal, headers: {
      Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: DOORDASH_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 403, 429, 503] });
    const body = decodeText(bytes);
    // The page's own strings mention CAPTCHAs, so only a refusal or a page without the site's server data is read for a check.
    if (response.status !== 200 || !body.includes('self.__next_f')) {
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'DoorDash answered with a verification page');
      if (response.status !== 200) throw new TransportError(PROVIDER, 'DoorDash tracking is unavailable', { status: response.status });
      throw new SchemaError(PROVIDER, 'DoorDash answered with a page other than its order page');
    }
    return parseDoorDash(body, number);
  }

  fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeDoorDashNumber(raw);
    // A read that fails to reach the site, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new DoorDashTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
