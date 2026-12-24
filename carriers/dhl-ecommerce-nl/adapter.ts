import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { dhlEcommerceNlWaited, normalizeDhlEcommerceNlNumber, parseDhlEcommerceNl, parseDhlEcommerceNlNotFound, parseDhlEcommerceNlPoint } from './parser.js';

const PROVIDER = 'DHL eCommerce Netherlands';
// The gateway behind my.dhlecommerce.nl. A key without a postcode returns the
// public history and neither the recipient's details nor the pickup point.
const ENDPOINT = 'https://api-gw.dhlparcel.nl/track-trace';
const MAX_BYTES = 2_000_000;
const POINT_TIMEOUT_MS = 4_000;
// What the point leaves of the lookup's time, so that its end never becomes the lookup's.
const POINT_RESERVE_MS = 500;
// A delivery postcode as the page adds it to the key: capitals and digits alone.
const POSTCODE = /^(?=.*\d)[A-Z0-9]{3,10}$/;

export class DhlEcommerceNlTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  fetch(raw: string, context: TrackingContext = {}, postcode?: string | null) {
    const number = normalizeDhlEcommerceNlNumber(raw);
    return runSteps({ carrier: 'dhl-ecommerce-nl', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      signal.throwIfAborted();
      if (remainingMs <= 0) throw new BudgetExceededError(PROVIDER, context.budgetMs ?? 15_000);
      const deadline = performance.now() + remainingMs;
      const { response, bytes } = await this.ask(number, remainingMs, signal);
      if (response.status === 404) return parseDhlEcommerceNlNotFound(new TextDecoder().decode(bytes));
      if (response.status !== 200) throw new IndeterminateError(PROVIDER, 'DHL eCommerce Netherlands returned an inconclusive tracking response');
      let payload: unknown;
      try { payload = parseJsonBytes(bytes, PROVIDER); }
      catch (cause) { throw new SchemaError(PROVIDER, 'DHL eCommerce Netherlands returned invalid tracking JSON', { cause }); }
      const result = parseDhlEcommerceNl(payload, number);
      return { ...result, ...await this.pickupPoint(number, postcode, result, deadline - performance.now(), signal) };
    } }]);
  }

  private ask(key: string, timeoutMs: number, signal: AbortSignal) {
    const url = new URL(ENDPOINT);
    url.searchParams.set('key', key);
    return fetchBounded(url, { signal, headers: { Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) } }, {
      provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: MAX_BYTES,
      allowHttpStatuses: [404], fetcher: this.options.fetcher,
    });
  }

  /**
   * The ServicePoint or parcel locker a parcel waits at or was collected from, which the gateway names only when the key
   * holds the delivery postcode. The history stands without it, and says so of a postcode that is not the parcel's.
   */
  private async pickupPoint(number: string, rawPostcode: string | null | undefined, result: CarrierResult, leftMs: number, signal: AbortSignal):
  Promise<Partial<Pick<CarrierResult, 'pickup_point' | 'dpd_postcode_verified'>>> {
    const postcode = (rawPostcode ?? '').replace(/[\s-]/g, '').toUpperCase();
    const timeoutMs = Math.min(POINT_TIMEOUT_MS, leftMs - POINT_RESERVE_MS);
    if (!POSTCODE.test(postcode) || !dhlEcommerceNlWaited(result) || timeoutMs < 500) return {};
    try {
      const { response, bytes } = await this.ask(`${number}+${postcode}`, timeoutMs, signal);
      if (response.status === 404) parseDhlEcommerceNlNotFound(new TextDecoder().decode(bytes));
      const point = response.status === 200 ? parseDhlEcommerceNlPoint(parseJsonBytes(bytes, PROVIDER), number) : null;
      return point ? { pickup_point: point } : {};
    } catch (error) {
      signal.throwIfAborted();
      // The gateway has just shown the parcel, so the key it doesn't know is wrong by its postcode.
      return error instanceof NotFoundError ? { dpd_postcode_verified: false } : {};
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new DhlEcommerceNlTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'dhl-ecommerce-nl', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context, input.postcode),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeDhlEcommerceNlNumber(number))) };
};
