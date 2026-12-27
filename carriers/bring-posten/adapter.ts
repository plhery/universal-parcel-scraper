import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeBringNumber, parseBring, pickupUnit } from './parser.js';
import { PAGE_ROUTE, POSTEN_PAGE_HOST, pageConsignment, redirectsToPosten } from './page.js';
import { BringUnits } from './units.js';

export class BringTracker {
  private readonly units: BringUnits;

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    this.units = new BringUnits(options);
  }

  fetch(raw: string, context: TrackingContext = {}) {
    const number = normalizeBringNumber(raw);
    return runSteps({ carrier: 'bring-posten', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{
      // The tracking page's own data route. For some items from abroad that Posten handles it redirects to
      // Posten's own tracking page for the same number, whose data route shows them.
      id: 'website',
      run: async ({ signal, remainingMs }) => {
        signal.throwIfAborted();
        const deadline = performance.now() + remainingMs;
        const page = (host: string) => fetchBounded(
          `https://${host}/sporing/${number}.data?lang=en&_routes=${encodeURIComponent(PAGE_ROUTE)}`,
          { signal, headers: { Accept: '*/*', 'User-Agent': userAgentOf(this.options.userAgent) } }, { provider: 'Bring',
            timeoutMs: Math.max(1, Math.floor(deadline - performance.now())), maxBytes: 1_000_000, allowHttpStatuses: [404], fetcher: this.options.fetcher });
        let { response, bytes } = await page('sporing.bring.no');
        if (redirectsToPosten(decodeText(bytes), number)) ({ response, bytes } = await page(POSTEN_PAGE_HOST));
        const payload = pageConsignment(decodeText(bytes), response.status);
        const result = parseBring(payload, raw);
        // The reply names the point and its unit; the map its link opens has the address and hours. The history stands without it.
        const unit = result.pickup_point ? pickupUnit(payload, raw) : null;
        const found = unit && await this.units.find(unit, signal, deadline - performance.now());
        return found ? { ...result, pickup_point: `${result.pickup_point}\n${found.address}`,
          ...(found.hours && result.current_stage === 'ready_for_pickup' ? { pickup_hours: found.hours } : {}) } : result;
      },
    }]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new BringTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'bring-posten', recordsSteps: true, steps: ['website'], track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeBringNumber(number))) };
};
