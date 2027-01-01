import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, CarrierError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { JNT_CARGO_INDONESIA, JNT_CARGO_MAX_BYTES, normalizeJntCargoNumber, parseJntCargoJson, type JntCargoNetwork } from './parser.js';

export class JntCargoTracker {
  private readonly network: JntCargoNetwork;

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; network?: JntCargoNetwork } = {}) {
    this.network = options.network ?? JNT_CARGO_INDONESIA;
  }

  async fetch(raw: string, context: TrackingContext = {}) {
    const { network } = this;
    const number = normalizeJntCargoNumber(raw, network);
    const budgetMs = context.budgetMs ?? 15_000;
    if (!Number.isFinite(budgetMs)) throw new TypeError(`${network.name} budget must be finite`);
    return runSteps({ carrier: network.id, budgetMs, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      try {
        const { bytes } = await fetchBounded(network.endpoint, {
          method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
            ...(network.language ? { language: network.language } : {}) },
          body: JSON.stringify({ waybillNo: number, langType: 'EN', searchWaybillOrCustomerOrderId: '1' }),
        }, { provider: network.id, timeoutMs: Math.max(1, Math.floor(remainingMs)), maxBytes: JNT_CARGO_MAX_BYTES,
          fetcher: this.options.fetcher });
        signal.throwIfAborted();
        return parseJntCargoJson(decodeText(bytes), number, network);
      } catch (error) {
        if (signal.aborted) {
          if (signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError') throw new BudgetExceededError(network.id, budgetMs);
          throw signal.reason;
        }
        // Bounded transport diagnostics can contain the waybill or recipient
        // details. Keep the taxonomy and retry window without those payloads.
        if (error instanceof UpstreamHttpError || error instanceof UpstreamNetworkError) {
          const kind = error instanceof UpstreamHttpError && [404, 410].includes(error.status) ? 'transport' : error.kind;
          throw new CarrierError(kind, network.id, `${network.name} tracking failed (${kind})`, {
            status: error.status, retryAfterMs: error.retryAfterMs, reason: error.reason,
          });
        }
        throw error;
      }
    } }]);
  }
}

/** A network's adapter: one anonymous history request, which also tells whether the network knows the waybill. */
export function jntCargoAdapter(network: JntCargoNetwork): AdapterFactory {
  return environment => {
    const tracker = new JntCargoTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent, network });
    return { id: network.id, recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeJntCargoNumber(number, network))) };
  };
}

export const adapter: AdapterFactory = jntCargoAdapter(JNT_CARGO_INDONESIA);
