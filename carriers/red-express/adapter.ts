import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizeRedExpressNumber, parseRedExpress, PROVIDER, RED_EXPRESS_MAX_BYTES } from './parser.js';

export { normalizeRedExpressNumber, parseRedExpress } from './parser.js';

/** The lookup the tracking window on redexpress.kg asks, on the firm's own system. */
export const RED_EXPRESS_LOOKUP = 'https://www.expresscargo.cloud/api/users/get_invoice';
const PAGE = 'https://redexpress.kg/';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment/i;
const DEFAULT_BUDGET_MS = 20_000;

/** The window's request for one number, in `invoice`. */
export const redExpressLookupUrl = (number: string): string => `${RED_EXPRESS_LOOKUP}?${new URLSearchParams({ invoice: number })}`;

export class RedExpressTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(redExpressLookupUrl(number), {
      signal, headers: { Accept: 'application/json, text/plain, */*', Origin: 'https://redexpress.kg', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: CARRIER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: RED_EXPRESS_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 405] });
    const body = decodeText(bytes, 'utf-8');
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    // A redirect or a missing route is a moved lookup, not a missing waybill.
    if (response.status !== 200) throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
    let payload: unknown;
    try {
      payload = JSON.parse(body.replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`, { cause: error });
    }
    return parseRedExpress(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeRedExpressNumber(raw);
    // A read that fails to reach the lookup, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new RedExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
