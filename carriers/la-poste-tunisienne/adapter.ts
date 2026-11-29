import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { laPosteTunisienneNumber, parseLaPosteTunisienne, PROVIDER } from './parser.js';

// The bare host serves the tracker; www. answers IIS's 404 for it. The HTTPS
// certificate chain is incomplete, so the page is read over plain HTTP.
export const LA_POSTE_TUNISIENNE_ENDPOINT = 'http://rapidposte.poste.tn/fr/Item_Events.asp';

export class LaPosteTunisienneTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = laPosteTunisienneNumber(raw);
    // A route into Tunisia can take most of twenty seconds.
    return runSteps({ carrier: 'la-poste-tunisienne', budgetMs: context.budgetMs ?? 30_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const { response, bytes } = await fetchBounded(`${LA_POSTE_TUNISIENNE_ENDPOINT}?${new URLSearchParams({ ItemId: number })}`, {
        method: 'GET', signal, headers: { Accept: 'text/html', 'User-Agent': userAgentOf(this.options.userAgent) },
      }, { provider: PROVIDER, timeoutMs: remainingMs, fetcher: this.options.fetcher, maxBytes: 512 * 1024, allowHttpStatuses: [404, 410] });
      if ([404, 410].includes(response.status)) throw new TransportError(PROVIDER, 'La Poste Tunisienne tracking page is unavailable');
      // The page declares windows-1256 in a meta tag; the server names no charset.
      return parseLaPosteTunisienne(decodeText(bytes, 'windows-1256'), number);
    } }]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new LaPosteTunisienneTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'la-poste-tunisienne', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => laPosteTunisienneNumber(number))) };
};
