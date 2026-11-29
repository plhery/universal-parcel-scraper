import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizePolarisNumber, parsePolaris, POLARIS_MAX_BYTES, PROVIDER } from './parser.js';

/** The trace service Polaris's trace page asks, on its own port. */
export const POLARIS_TRACE = 'https://api.polaristransport.com:1984/restgateway/services/TraceAPI/Trace';
// The key Polaris's trace page sends for every visitor.
const API_KEY = 'NzQxNzg2MzM5MjM4MzA5MQ'; // gitleaks:allow

export class PolarisTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizePolarisNumber(raw);
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const { response, bytes } = await fetchBounded(`${POLARIS_TRACE}?${new URLSearchParams({ APIKey: API_KEY, Probill: number })}`, {
        method: 'GET', signal, headers: {
          Accept: 'application/json, text/javascript, */*; q=0.01', Origin: 'https://www.polaristransport.com',
          Referer: 'https://www.polaristransport.com/', 'User-Agent': userAgentOf(this.options.userAgent),
        },
      }, { provider: PROVIDER, timeoutMs: remainingMs, fetcher: this.options.fetcher, maxBytes: POLARIS_MAX_BYTES, allowHttpStatuses: [404, 410] });
      if ([404, 410].includes(response.status)) throw new TransportError(PROVIDER, 'The Polaris trace service is unavailable', { status: response.status });
      return parsePolaris(decodeText(bytes), number);
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PolarisTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizePolarisNumber(number))),
  };
};
