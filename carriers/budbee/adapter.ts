import type { AdapterEnvironment, AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { readBudbeeTrackingUrl } from '../../core/catalog/urls.js';
import { UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  budbeeOrder, budbeePayload, isRefusal, linkOnly, MAX_BYTES, normalizeBudbeeNumber, opened, parseBudbeeDoor, parseBudbeeLocker, PROVIDER, withLockerHistory,
} from './parser.js';

const API = 'https://tracking.budbee.com/api';

/** A transport failure without its request, whose header holds the link's code. */
function withoutCode(error: unknown): unknown {
  if (error instanceof UpstreamHttpError) return new UpstreamHttpError(PROVIDER, error.status, error.retryAfterMs);
  if (error instanceof UpstreamNetworkError) return new UpstreamNetworkError(PROVIDER, new Error('Budbee request failed'));
  return error;
}

export class BudbeeTracker {
  constructor(private readonly environment: AdapterEnvironment) {}

  /**
   * The reads of Budbee's tracker page: which kind of order the ID names, then that order, which Budbee answers under
   * its ID with the recipient hidden. A link's code opens the locker order's history too.
   */
  fetch(id: string, code: string | null, context: TrackingContext = {}): Promise<CarrierResult> {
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
      const language: Record<string, string> = locale ? { 'App-Locale': locale } : {};
      const order = async (path: string, what: string) => {
        // A code Budbee refuses leaves what it shows under the ID alone.
        for (const headers of [...(code ? [{ ...language, Authorization: code }] : []), language]) {
          try {
            return await read(path, what, headers);
          } catch (error) {
            if (!isRefusal(error)) throw error;
          }
        }
        throw linkOnly();
      };
      if (type === 'DELIVERY') return parseBudbeeDoor(await order(`/v3/orders/${id}`, 'a door delivery'), id);
      const box = await order(`/box/${id}`, 'a locker delivery');
      current = parseBudbeeLocker(box, id);
      return code && opened(box) ? withLockerHistory(current, box, await read(`/box/${id}/checkpoints`, 'a history', { ...language, Authorization: code })) : current;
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
    const id = normalizeBudbeeNumber(input.number);
    return tracker.fetch(id, input.trackingUrl ? readBudbeeTrackingUrl(input.trackingUrl, id).code : null, context);
  } };
};
