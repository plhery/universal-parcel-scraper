import type { AdapterFactory, Recognition, TrackingContext } from '../../core/adapter/index.js';
import { isLmParcelReference } from '../../core/detection/lmParcel.js';
import { ChallengeError, NotFoundError, SchemaError, TransportError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded } from '../../core/transport/boundedFetch.js';
import { userAgentOf } from '../../core/transport/userAgent.js';
import { LM_PARCEL_BASE, lmParcelSummaryActivity, normalizeLmParcelNumber, parseLmParcel, parseLmParcelSummary, PROVIDER } from './parser.js';

export class LmParcelTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; userAgent?: string; recorder?: StepRecorder } = {}) {}

  /** A JSON reply from LM Parcel's public route API, before the deadline. */
  private async json(url: string, body: string | undefined, signal: AbortSignal, deadline: number): Promise<unknown> {
    signal.throwIfAborted();
    const left = Math.floor(deadline - performance.now());
    if (left < 1) throw new UpstreamNetworkError(PROVIDER, new DOMException('The tracking attempt timed out', 'TimeoutError'));
    const { response, bytes } = await fetchBounded(url, { ...(body ? { method: 'POST', body } : {}), signal,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json;charset=UTF-8', 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, timeoutMs: left, maxBytes: 1024 * 1024, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 410] });
    signal.throwIfAborted();
    if (response.status === 403) throw new ChallengeError(PROVIDER, 'LM Parcel refused public tracking');
    if (response.status !== 200) throw new TransportError(PROVIDER, 'LM Parcel tracking is unavailable', { status: response.status });
    if (response.url && response.url !== url) throw new SchemaError(PROVIDER, 'LM Parcel returned another tracking route');
    const text = decodeText(bytes).replace(/^\uFEFF/, '');
    if (response.headers.get('cf-mitigated') === 'challenge' || /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Access Denied|Attention Required)|verify (?:that )?you are human/i.test(text.slice(0, 64_000))) {
      throw new ChallengeError(PROVIDER, 'LM Parcel returned browser verification');
    }
    try { return JSON.parse(text); } catch { throw new SchemaError(PROVIDER, 'LM Parcel returned a reply that is not JSON'); }
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeLmParcelNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const deadline = performance.now() + timeoutMs;
      const summary = await this.json(`${LM_PARCEL_BASE}findwaybill`, JSON.stringify([number]), signal, deadline);
      const bound = parseLmParcelSummary(summary, number);
      const details = await this.json(`${LM_PARCEL_BASE}findwaybillDetails?waybillNo=${encodeURIComponent(String(bound.waybillNo))}`, undefined, signal, deadline);
      return parseLmParcel(summary, details, number);
    };
    return runSteps({ carrier: 'lm-parcel', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }

  /**
   * Whether LM Parcel holds the number, from its search alone: the waybill the search binds to the
   * whole reference is held, and only the bound empty signature is absence. Recognition's budget is
   * a few seconds, which the search and the details together, each about a second on a cold
   * connection, overrun once the first attempt gets half of it; the search gets all of it.
   */
  async recognize(raw: string, context: TrackingContext = {}): Promise<Recognition> {
    if (!isLmParcelReference(raw)) return { known: false };
    const number = normalizeLmParcelNumber(raw);
    try {
      return await runSteps({ carrier: 'lm-parcel', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
        recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
        const summary = await this.json(`${LM_PARCEL_BASE}findwaybill`, JSON.stringify([number]), signal, performance.now() + remainingMs);
        return { known: true, ...lmParcelSummaryActivity(parseLmParcelSummary(summary, number)) };
      } }]);
    } catch (error) {
      if (error instanceof NotFoundError) return { known: false };
      throw error;
    }
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new LmParcelTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent, recorder: environment.recorder });
  return { id: 'lm-parcel', recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
