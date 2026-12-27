import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { isRecord } from '../../core/types.js';
import { dhlEcommerceNlWaited, normalizeDhlEcommerceNlNumber, parseDhlEcommerceNl, parseDhlEcommerceNlDetails, parseDhlEcommerceNlNotFound,
  parseDhlEcommerceNlPoint } from './parser.js';

const PROVIDER = 'DHL eCommerce Netherlands';
// The gateway behind my.dhlecommerce.nl: a parcel's scans, for its number alone, and the pickup point too for one that
// ends in the delivery postcode.
const ENDPOINT = 'https://api-gw.dhlparcel.nl/track-trace';
// What the tracking page itself asks. A key without a postcode gives the weight and the size, one that ends in the
// delivery postcode the sender, the recipient, the pickup point and the signer too.
const PAGE_ENDPOINT = 'https://my.dhlecommerce.nl/receiver-parcel-api/track-trace';
const MAX_BYTES = 2_000_000;
const DETAILS_TIMEOUT_MS = 4_000;
// What the details leave of the lookup's time, so that their end never becomes the lookup's.
const DETAILS_RESERVE_MS = 500;
const DETAILS_MIN_MS = 500;
const detailsTimeoutMs = (deadline: number): number => Math.floor(Math.min(DETAILS_TIMEOUT_MS, deadline - performance.now() - DETAILS_RESERVE_MS));
// A delivery postcode as the page adds it to the key: capitals and digits alone.
const POSTCODE = /^(?=.*\d)[A-Z0-9]{3,10}$/;

export class DhlEcommerceNlTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  fetch(raw: string, context: TrackingContext = {}, postcode?: string | null, recognizing = false) {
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
      return recognizing ? result : { ...result, ...await this.details(number, postcode, result, deadline, signal) };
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

  /** What the tracking page shows beside the history, which stands without it and says so of a postcode that is not the parcel's. */
  private async details(number: string, rawPostcode: string | null | undefined, result: CarrierResult, deadline: number, signal: AbortSignal):
  Promise<Partial<CarrierResult>> {
    const postcode = (rawPostcode ?? '').replace(/[\s-]/g, '').toUpperCase();
    const key = POSTCODE.test(postcode) ? `${number}+${postcode}` : null;
    const opened = key ? await this.askPage(key, number, result, deadline, signal) : null;
    if (opened && opened !== 'unknown') return opened;
    // DHL weighs and measures a parcel in its first hub. The number alone also tells a postcode that is not the parcel's from
    // a parcel that the gateway still shows and the page doesn't hold.
    const received = result.events?.some((event) => event.stage !== 'registered');
    const alone = received && (!key || opened === 'unknown') ? await this.askPage(number, number, result, deadline, signal) : null;
    if (alone && alone !== 'unknown') return key ? { ...alone, dpd_postcode_verified: false } : alone;
    return key ? this.gatewayPoint(key, number, result, deadline, signal) : {};
  }

  /** The point the parcel waits at or was collected from, which the gateway names where the page tells nothing. */
  private async gatewayPoint(key: string, number: string, result: CarrierResult, deadline: number, signal: AbortSignal): Promise<Partial<CarrierResult>> {
    const timeoutMs = detailsTimeoutMs(deadline);
    if (!dhlEcommerceNlWaited(result) || timeoutMs < DETAILS_MIN_MS) return {};
    try {
      const { response, bytes } = await this.ask(key, timeoutMs, signal);
      if (response.status === 404) parseDhlEcommerceNlNotFound(new TextDecoder().decode(bytes));
      return response.status === 200 ? parseDhlEcommerceNlPoint(parseJsonBytes(bytes, PROVIDER), number, result) : {};
    } catch (error) {
      signal.throwIfAborted();
      // The gateway has just shown the parcel, so the key it doesn't know is wrong by its postcode.
      return error instanceof NotFoundError ? { dpd_postcode_verified: false } : {};
    }
  }

  /** The page's answer to a key: what it shows of the parcel, that it doesn't know the key, or null for any other. */
  private async askPage(key: string, number: string, result: CarrierResult, deadline: number, signal: AbortSignal):
  Promise<Partial<CarrierResult> | 'unknown' | null> {
    const timeoutMs = detailsTimeoutMs(deadline);
    if (timeoutMs < DETAILS_MIN_MS) return null;
    const url = new URL(PAGE_ENDPOINT);
    url.searchParams.set('key', key);
    url.searchParams.set('role', 'consumer-receiver');
    try {
      const { response, bytes } = await fetchBounded(url, { signal,
        headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': userAgentOf(this.options.userAgent) } }, {
        provider: PROVIDER, timeoutMs, maxBytes: MAX_BYTES, allowHttpStatuses: [404], fetcher: this.options.fetcher });
      const payload = parseJsonBytes(bytes, PROVIDER);
      if (response.status === 404) return isRecord(payload) && payload.key === 'ParcelNotFoundInDatabase' ? 'unknown' : null;
      return response.status === 200 ? parseDhlEcommerceNlDetails(payload, number, result) : null;
    } catch {
      signal.throwIfAborted();
      return null;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new DhlEcommerceNlTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'dhl-ecommerce-nl', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context, input.postcode),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context, undefined, true),
      () => accepted(() => normalizeDhlEcommerceNlNumber(number))) };
};
