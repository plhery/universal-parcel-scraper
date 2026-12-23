import type { AdapterEnvironment, AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { readBudbeeTrackingUrl } from '../../core/catalog/urls.js';
import { InputRequiredError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { budbeeOrder, budbeePayload, MAX_BYTES, normalizeBudbeeNumber, parseBudbeeDoor, parseBudbeeLocker, PROVIDER, withLockerHistory } from './parser.js';

const API = 'https://tracking.budbee.com/api';

/** A transport failure without its request, whose header holds the link's code. */
function withoutCode(error: unknown): unknown {
  if (error instanceof UpstreamHttpError) return new UpstreamHttpError(PROVIDER, error.status, error.retryAfterMs);
  if (error instanceof UpstreamNetworkError) return new UpstreamNetworkError(PROVIDER, new Error('Budbee request failed'));
  return error;
}

export class BudbeeTracker {
  constructor(private readonly environment: AdapterEnvironment) {}

  /** The reads of Budbee's tracker page: which kind of order the ID names, then that order with the link's code. */
  fetch(id: string, code: string, context: TrackingContext = {}): Promise<CarrierResult> {
    let current: CarrierResult | null = null;
    const attempt = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const deadline = performance.now() + timeoutMs;
      const read = async (path: string, what: string, headers: Record<string, string> = {}) => {
        signal.throwIfAborted();
        try {
          const { bytes, response } = await fetchBounded(`${API}${path}`, {
            signal, headers: { Accept: 'application/json', 'Budbee-client': 'web', 'User-Agent': userAgentOf(this.environment.userAgent), ...headers },
          }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(deadline - performance.now())), maxBytes: MAX_BYTES,
            fetcher: this.environment.fetcher, redirect: 'error', allowHttpStatuses: [401, 403, 404] });
          return budbeePayload(response.status, decodeText(bytes), what);
        } catch (error) { throw withoutCode(error); }
      };
      const { type, locale } = budbeeOrder(await read(`/v3/orders/${id}/meta`, 'an order'));
      const opened = { Authorization: code, ...(locale ? { 'App-Locale': locale } : {}) };
      if (type === 'DELIVERY') return parseBudbeeDoor(await read(`/v3/orders/${id}`, 'a door delivery', opened), id);
      current = parseBudbeeLocker(await read(`/box/${id}`, 'a locker delivery', opened), id);
      return withLockerHistory(current, await read(`/box/${id}/checkpoints`, 'a history', opened));
    };
    return runSteps({ carrier: 'budbee', budgetMs: context.budgetMs ?? 15000, signal: context.signal, recorder: this.environment.recorder }, [
      { id: 'direct', run: ({ signal, remainingMs }) => attempt(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => attempt(signal, remainingMs)),
      // A history that cannot be read leaves the state the same lookup gave.
      { id: 'summary', recovers: () => current !== null, run: () => Promise.resolve(current!) },
    ]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new BudbeeTracker(environment);
  return { id: 'budbee', recordsSteps: true, steps: ['direct', 'retry', 'summary'], track: (input, context) => {
    const link = input.trackingUrl ? readBudbeeTrackingUrl(input.trackingUrl, normalizeBudbeeNumber(input.number)) : null;
    if (!link?.code) throw new InputRequiredError(PROVIDER, 'trackingUrl', 'Budbee shows a parcel only through the complete link in its own message');
    return tracker.fetch(link.id, link.code, context);
  } };
};
