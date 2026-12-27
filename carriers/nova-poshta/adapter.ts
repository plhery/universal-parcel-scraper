import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, NotFoundError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import { runSteps, type StepSpec } from '../../core/runner/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isNovaPoshtaRedirected, isNovaPoshtaWaybill, normalizeNovaPoshtaNumber, novaPoshtaBranchStreet, parseNovaPoshta, parseNovaPoshtaHistory } from './parser.js';
const HISTORY_ENDPOINT = 'https://api.novapost.com/site/v.1.0/shipments/tracking/';
const SUMMARY_ENDPOINT = 'https://api.novaposhta.ua/v2.0/json/';
// The branch's street is read only while the history is in hand and time remains.
const STREET_TIMEOUT_MS = 4_000;
const STREET_MIN_MS = 1_000;
export class NovaPoshtaTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}
  /** The status API's record of a waybill, asked without the recipient's phone. */
  private async status(number: string, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
    const { bytes } = await fetchBounded(SUMMARY_ENDPOINT, { method: 'POST', signal, headers: { 'Content-Type': 'application/json',
      'User-Agent': userAgentOf(this.options.userAgent) }, body: JSON.stringify({ modelName: 'TrackingDocument', calledMethod: 'getStatusDocuments',
        methodProperties: { Documents: [{ DocumentNumber: number, Phone: '' }], Language: 'EN' }, system: 'Tracking' }) }, {
        provider: 'Nova Poshta', timeoutMs, maxBytes: 500_000, fetcher: this.options.fetcher });
    return parseJsonBytes(bytes, 'Nova Poshta');
  }
  /** The history with the street of the branch or locker it names, which only the status API gives. It stands without it. */
  private async withStreet(result: CarrierResult, number: string, signal: AbortSignal, leftMs: number, context: TrackingContext): Promise<CarrierResult> {
    const point = result.pickup_point;
    if (!point || !isNovaPoshtaWaybill(number) || leftMs < STREET_MIN_MS) return result;
    try {
      const payload = await this.status(number, signal, Math.min(STREET_TIMEOUT_MS, Math.floor(leftMs)));
      const street = novaPoshtaBranchStreet(payload, number, point);
      const [branch, ...town] = point.split('\n');
      return street ? { ...result, pickup_point: [branch, street, ...town].join('\n') } : result;
    } catch {
      context.signal?.throwIfAborted();
      return result;
    }
  }
  /** One lookup; a recognition leaves the branch's street out. */
  async fetch(raw: string, context: TrackingContext = {}, street = true) {
    const number = normalizeNovaPoshtaNumber(raw);
    const direct: StepSpec<CarrierResult> = { id: 'direct', run: async ({ signal, remainingMs }) => {
      const deadline = performance.now() + remainingMs;
      const { response, bytes } = await fetchBounded(`${HISTORY_ENDPOINT}${number}`, { signal, headers: {
        Accept: 'application/json', 'Accept-Language': 'en', 'User-Agent': userAgentOf(this.options.userAgent) } }, {
        provider: 'Nova Poshta', timeoutMs: Math.max(1, Math.floor(remainingMs)), maxBytes: 1_000_000,
        allowHttpStatuses: [404, 422], fetcher: this.options.fetcher });
      const payload = parseJsonBytes(bytes, 'Nova Poshta');
      if (!response.ok) {
        if (response.status === 404 && isRecord(payload) && isRecord(payload.errors) && payload.errors.errorMessage === 'not_found') {
          throw new NotFoundError('Nova Poshta');
        }
        throw new IndeterminateError('Nova Poshta', 'Nova Poshta could not return movement history');
      }
      const result = parseNovaPoshtaHistory(payload, number);
      return street && !isNovaPoshtaRedirected(payload, number) ? this.withStreet(result, number, signal, deadline - performance.now(), context) : result;
    } };
    const summary: StepSpec<CarrierResult> = { id: 'summary', run: async ({ signal, remainingMs }) => {
      try {
        return parseNovaPoshta(await this.status(number, signal, Math.max(1, Math.floor(remainingMs))), number);
      } catch (error) {
        if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) throw new TransportError('Nova Poshta', 'Nova Poshta tracking endpoint is unavailable', { cause: error });
        throw error;
      }
    } };
    // The older status API knows Ukrainian waybills only, so an international number asks the movement feed alone.
    return runSteps({ carrier: 'nova-poshta', signal: context.signal, budgetMs: context.budgetMs ?? 15_000,
      recorder: this.options.recorder ?? NOOP_RECORDER }, isNovaPoshtaWaybill(number) ? [direct, summary] : [direct]);
  }
}
export const adapter: AdapterFactory = environment => {
  const tracker = new NovaPoshtaTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'nova-poshta', recordsSteps: true, steps: ['direct', 'summary'], track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context, false), () => accepted(() => normalizeNovaPoshtaNumber(number))) };
};
