import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { namesWaybillInvalid, normalizeTransExpressNumber, parseTransExpressCod, parseTransExpressDomestic, PROVIDER,
  TRANS_EXPRESS_MAX_BYTES } from './parser.js';

export { normalizeTransExpressNumber, parseTransExpressCod, parseTransExpressDomestic } from './parser.js';

/** The tracking page, sent as the referrer. */
export const TRANS_EXPRESS_PAGE = 'https://tracking.transexpress.lk/tracking';
/** Where the page asks for a cash-on-delivery parcel. */
export const transExpressCodLookup = (number: string) => `https://api.transexpress.lk/api/v1/tracking?waybill_id=${encodeURIComponent(number)}`;
/** Where the page asks for a domestic parcel. */
export const transExpressDomesticLookup = (number: string) => `https://domestic.transexpress.lk/order-tracking?waybill_id=${encodeURIComponent(number)}`;
const DEFAULT_BUDGET_MS = 20_000;

function errorsOf(body: string, key: string): unknown {
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) ? reply[key] : undefined;
  } catch {
    return undefined;
  }
}

export class TransExpressTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeTransExpressNumber(raw);
    const ask = async (url: string, signal: AbortSignal, timeoutMs: number) => {
      const { response, bytes } = await fetchBounded(url, { signal, headers: { Accept: 'application/json', Referer: TRANS_EXPRESS_PAGE,
        'User-Agent': userAgentOf(this.options.userAgent) } }, { provider: PROVIDER, timeoutMs, maxBytes: TRANS_EXPRESS_MAX_BYTES,
        fetcher: this.options.fetcher, redirect: 'manual', allowHttpStatuses: [201, 301, 302, 303, 307, 308, 401, 403, 404, 410, 422, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
      return { status: response.status, body: decodeText(bytes, 'utf-8') };
    };
    return runSteps({ carrier: 'trans-express-lk', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const deadline = Date.now() + remainingMs;
      // Cash-on-delivery parcels first, on half the time; the domestic service gets the rest.
      const cod = await ask(transExpressCodLookup(number), signal, Math.max(1, Math.floor(remainingMs / 2)));
      if (cod.status === 200) return parseTransExpressCod(cod.body, number);
      if (cod.status !== 422) throw new TransportError(PROVIDER, `${PROVIDER} tracking service moved`, { status: cod.status });
      if (!namesWaybillInvalid(errorsOf(cod.body, 'error'))) throw new SchemaError(PROVIDER, `${PROVIDER} refused the waybill for another reason`);

      const domestic = await ask(transExpressDomesticLookup(number), signal, Math.max(1, deadline - Date.now()));
      if (domestic.status === 201) return parseTransExpressDomestic(domestic.body, number);
      if (domestic.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} domestic tracking moved`, { status: domestic.status });
      if (namesWaybillInvalid(errorsOf(domestic.body, 'errors'))) throw new NotFoundError(PROVIDER);
      throw new SchemaError(PROVIDER, `${PROVIDER} returned a domestic reply in another layout`);
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TransExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'trans-express-lk', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
