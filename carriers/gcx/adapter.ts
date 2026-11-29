import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { MAX_BYTES, normalizeGcxNumber, parseGcxTracking, provider, searchForm } from './parser.js';

/** The tracker gcx.co.il frames on its tracking page. */
export const GCX_TRACKER = 'https://info.gcx.co.il/gcx_event/Default.aspx';

export class GcxTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeGcxNumber(raw);
    return runSteps({
      carrier: provider, budgetMs: context.budgetMs ?? 20_000, signal: context.signal, recorder: this.options.recorder ?? NOOP_RECORDER,
    }, [{
      id: 'direct',
      run: async ({ signal, remainingMs }) => {
        const deadline = performance.now() + remainingMs;
        const headers = { Accept: 'text/html', 'User-Agent': userAgentOf(this.options.userAgent) };
        const read = async (init: RequestInit): Promise<string> => {
          signal.throwIfAborted();
          const left = Math.floor(deadline - performance.now());
          if (left <= 0) throw new BudgetExceededError(provider, remainingMs);
          const { bytes } = await fetchBounded(GCX_TRACKER, { ...init, signal }, {
            provider, fetcher: this.options.fetcher, timeoutMs: left, maxBytes: MAX_BYTES,
          });
          return decodeText(bytes);
        };

        // A WebForms page: the search posts the number back with the form's state and its button.
        const form = searchForm(await read({ method: 'GET', headers }), number);
        const reply = await read({
          method: 'POST', body: form,
          headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://info.gcx.co.il', Referer: GCX_TRACKER },
        });
        return parseGcxTracking(reply, number);
      },
    }]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new GcxTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: provider, recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
