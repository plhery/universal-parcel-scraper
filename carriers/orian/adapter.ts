import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizeOrianNumber, ORIAN_MAX_BYTES, orianSearchKey, parseOrianSearch, parseOrianShipment, PROVIDER } from './parser.js';

export { normalizeOrianNumber, orianSearchKey, parseOrianSearch, parseOrianShipment } from './parser.js';

/** The service behind Orian's e-commerce tracker page. */
export const ORIAN_API = 'https://tracking-ecom.orian.com/api/CargoTrackingSearch';
// The tenant the tracker's branding bootstrap resolves for Orian's e-commerce site.
const TENANT = '126';
const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 20_000;

/** The search the page sends, with its parameters in the page's order and an empty CAPTCHA answer. */
export const orianSearchUrl = (key: string): string =>
  `${ORIAN_API}/GetShipments?&Tenant=${TENANT}&SearchKey=${encodeURIComponent(key)}&CaptchaCode=&CaptchaKey=`;

/** The details of the shipment a search listed, by its key. */
export const orianShipmentUrl = (securityKey: string): string =>
  `${ORIAN_API}/GetShipment/?SecurityKey=${encodeURIComponent(securityKey)}&tenant=${TENANT}`;

export class OrianTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** One GET of the service. A 404 or a redirect is a moved service, not a missing parcel; other HTTP errors keep their kinds. */
  private async request(url: string, what: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
    const { response, bytes } = await fetchBounded(url, { method: 'GET', signal, headers: {
      Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: ORIAN_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 404, 410] });
    if (response.status !== 200) throw new TransportError(PROVIDER, `Orian's ${what} is unavailable`, { status: response.status });
    return decodeText(bytes);
  }

  /** The search, then the details of the one shipment it lists under the whole number. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const securityKey = parseOrianSearch(await this.request(orianSearchUrl(orianSearchKey(number)), 'search', signal, left()), number);
    signal.throwIfAborted();
    return parseOrianShipment(await this.request(orianShipmentUrl(securityKey), 'shipment service', signal, left()), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeOrianNumber(raw);
    // A read that fails to reach Orian, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new OrianTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeOrianNumber(number))),
  };
};
