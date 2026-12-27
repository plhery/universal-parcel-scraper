import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, NotFoundError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import { runSteps, type StepSpec } from '../../core/runner/index.js';
import { PointDirectory, withPointAddress } from '../../core/runner/pointDirectory.js';
import type { CarrierResult } from '../../core/result/index.js';
import type { PickupHours } from '../../core/result/pickupHours.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isNovaPoshtaRedirected, isNovaPoshtaWaybill, normalizeNovaPoshtaNumber, novaPoshtaBranchStreet, parseNovaPoshta, parseNovaPoshtaHistory } from './parser.js';
import { novaPoshtaPoint, novaPoshtaPointHours, novaPoshtaPointQuery, type NovaPoshtaPoint } from './points.js';
const HISTORY_ENDPOINT = 'https://api.novapost.com/site/v.1.0/shipments/tracking/';
const SUMMARY_ENDPOINT = 'https://api.novaposhta.ua/v2.0/json/';
// The branch's street is read only while the history is in hand and time remains.
const STREET_TIMEOUT_MS = 4_000;
const STREET_MIN_MS = 1_000;
export class NovaPoshtaTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}
  readonly #hours = new PointDirectory(async ({ signal, timeoutMs }, key) => {
    const point = JSON.parse(key) as NovaPoshtaPoint;
    return novaPoshtaPointHours(await this.ask(novaPoshtaPointQuery(point), signal, timeoutMs), point);
  });
  /** One question to the older API, which needs no key for these. */
  private async ask(body: object, signal: AbortSignal | undefined, timeoutMs: number): Promise<unknown> {
    const { bytes } = await fetchBounded(SUMMARY_ENDPOINT, { method: 'POST', signal, headers: { 'Content-Type': 'application/json',
      'User-Agent': userAgentOf(this.options.userAgent) }, body: JSON.stringify(body) }, {
        provider: 'Nova Poshta', timeoutMs, maxBytes: 500_000, fetcher: this.options.fetcher });
    return parseJsonBytes(bytes, 'Nova Poshta');
  }
  /** The status API's record of a waybill, asked without the recipient's phone. */
  private status(number: string, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
    return this.ask({ modelName: 'TrackingDocument', calledMethod: 'getStatusDocuments',
      methodProperties: { Documents: [{ DocumentNumber: number, Phone: '' }], Language: 'EN' }, system: 'Tracking' }, signal, timeoutMs);
  }
  /** The history with the hours of the branch or locker the parcel waits at, which the directory gives by its town's id and its number. */
  private async withHours(result: CarrierResult, history: unknown, leftMs: number, context: TrackingContext): Promise<CarrierResult> {
    let hours: PickupHours | null | undefined;
    await withPointAddress(result, { leftMs, signal: context.signal }, async (name, request) => {
      const point = novaPoshtaPoint(history, name.split('\n')[0]!);
      hours = point && await this.#hours.read(request, JSON.stringify(point));
      return null;
    });
    return hours ? { ...result, pickup_hours: hours } : result;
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
  /** One lookup; a recognition leaves the branch's street and hours out. */
  async fetch(raw: string, context: TrackingContext = {}, details = true) {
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
      if (!details) return result;
      const placed = isNovaPoshtaRedirected(payload, number) ? result : await this.withStreet(result, number, signal, deadline - performance.now(), context);
      return this.withHours(placed, payload, deadline - performance.now(), context);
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
