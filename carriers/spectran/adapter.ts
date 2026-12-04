import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeSpectranNumber, parseSpectran, PROVIDER, SPECTRAN_MAX_BYTES, spectranRows } from './parser.js';

export { normalizeSpectranNumber, parseSpectran } from './parser.js';

/** The open lookup the tracking page's "Track a shipment" box asks. */
export const SPECTRAN_LOOKUP = 'https://tracking.shipspectran.com/api/track';
const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 20_000;

export const spectranLookupUrl = (number: string): string => `${SPECTRAN_LOOKUP}?ref=${encodeURIComponent(number)}`;

export class SpectranTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    // The page's script sends its own header and asks for JSON.
    const { response, bytes } = await fetchBounded(spectranLookupUrl(number), { signal, headers: {
      Accept: 'application/json', 'X-Requested-With': 'mad-portal', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs, maxBytes: SPECTRAN_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: REDIRECTS });
    // A redirect is a moved service, not a missing shipment.
    if (response.status !== 200) throw new TransportError(PROVIDER, 'Spectran tracking moved', { status: response.status });
    if (!/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
      throw new SchemaError(PROVIDER, 'Spectran answered with a page instead of its tracking reply');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(decodeText(bytes));
    } catch (error) {
      throw new SchemaError(PROVIDER, 'Spectran returned a reply that is not JSON', { cause: error });
    }
    // No row is the page's "No shipment found" for the number.
    if (spectranRows(payload).length === 0) throw new NotFoundError(PROVIDER, 'Spectran has no shipment under this number');
    return parseSpectran(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeSpectranNumber(raw);
    // A read that fails to reach the tracker, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SpectranTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
