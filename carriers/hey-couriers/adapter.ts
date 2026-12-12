import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, HEY_COURIERS_MAX_BYTES, normalizeHeyCouriersNumber, parseHeyCouriersReply, PROVIDER } from './parser.js';

export { normalizeHeyCouriersNumber, parseHeyCouriersReply } from './parser.js';
export { heyCouriersStage } from './status.js';

/** The tracking page, whose origin the service sees. */
export const HEY_COURIERS_PAGE = 'https://heycouriers.com.au/tracking.html';
/** Where the tracking page asks for a number's statuses. */
export const heyCouriersLookup = (number: string) =>
  `https://app.services.heycouriers.com.au/tracking/package-tracking-details/?${new URLSearchParams({ hawb: number })}`;
const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 15_000;

/** One lookup as the tracking page makes it. Only HTTP 200 is an answer. */
async function readHeyCouriers(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(heyCouriersLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'application/json', Origin: 'https://heycouriers.com.au', Referer: HEY_COURIERS_PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: HEY_COURIERS_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 404, 410] });
  // The service answers HTTP 200 for a number it does not hold; a redirect or a 404 is a moved route.
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking service moved`, { status: response.status });
  return parseHeyCouriersReply(decodeText(bytes), number);
}

export class HeyCouriersTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeHeyCouriersNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readHeyCouriers(number, this.options, signal, timeoutMs);
    // A read that fails to reach the service, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HeyCouriersTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context) };
};
