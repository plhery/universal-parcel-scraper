import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { MaintenanceError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { ECOM_CARE_MAX_BYTES, normalizeEcomCareNumber, parseEcomCare, PROVIDER } from './parser.js';

export { normalizeEcomCareNumber, parseEcomCare } from './parser.js';

/** The lookup the tracking page at ecom.care/track/<code> asks. */
export const ECOM_CARE_LOOKUP = 'https://ecom.care/api/tracking/';
const REDIRECTS = [301, 302, 303, 307, 308];
// The lookup answers a code it has no shipment under with 404 and its own error code; the others are read too.
const ANSWERED = [404, 429, 503];
const DEFAULT_BUDGET_MS = 20_000;

export const ecomCareLookupUrl = (code: string): string => `${ECOM_CARE_LOOKUP}${encodeURIComponent(code)}`;

export class EcomCareTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(code: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(ecomCareLookupUrl(code), { signal, headers: {
      Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs, maxBytes: ECOM_CARE_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher,
      allowHttpStatuses: [...REDIRECTS, ...ANSWERED] });
    // A redirect is a moved service, not a missing shipment.
    if (REDIRECTS.includes(response.status)) throw new TransportError(PROVIDER, 'ECOMCARE tracking moved', { status: response.status });
    if (!/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
      throw new SchemaError(PROVIDER, 'ECOMCARE answered with a page instead of its tracking reply');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(decodeText(bytes));
    } catch (error) {
      throw new SchemaError(PROVIDER, 'ECOMCARE returned a reply that is not JSON', { cause: error });
    }
    const errorCode = isRecord(payload) && typeof payload.code === 'string' && !('data' in payload) ? payload.code : undefined;
    if (response.status === 404 && errorCode === 'NOT_FOUND') throw new NotFoundError(PROVIDER, 'ECOMCARE has no shipment under this tracking code');
    if (errorCode === 'RATE_LIMITED' || response.status === 429) throw new RateLimitedError(PROVIDER);
    if (errorCode === 'UNAVAILABLE' || response.status === 503) throw new MaintenanceError(PROVIDER, 'ECOMCARE tracking is temporarily unavailable');
    if (response.status !== 200) throw new SchemaError(PROVIDER, 'ECOMCARE returned an unexpected error', { status: response.status });
    return parseEcomCare(payload, code);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const code = normalizeEcomCareNumber(raw);
    // A read that fails to reach the tracker, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(code, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(code, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new EcomCareTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
