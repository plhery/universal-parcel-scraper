import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext, type TrackingInput } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isTrackYourParcelNumber } from './number.js';
import { MAERSK_MAX_BYTES, normalizeMaerskNumber, parseMaersk, PROVIDER } from './parser.js';
import { parseTrackYourParcel, TRACK_YOUR_PARCEL, TRACK_YOUR_PARCEL_MAX_BYTES, trackYourParcelPages } from './trackyourparcel.js';

/** The parcel page, which opens one parcel from its path. */
export const MAERSK_PAGE = 'https://www.maersk.com/tracking/parcel/';
/** The lookup that page makes for one parcel. */
export const MAERSK_API = 'https://api.maersk.com/ecommerce/tracking/public/packages/';
/** The consumer key Maersk's site sends every visitor with that lookup. */
export const MAERSK_CONSUMER_KEY = 'ooSqJh6xLjNGWf0kNLlrC6eAQGIVHdpI'; // gitleaks:allow

/** The catalog's first country for this carrier: a caller names a postcode's country only when it is another. */
const HOME = 'US';

export class MaerskTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** A parcel by its Maersk number, or on TrackYourParcel by a shop's link or by TrackYourParcel's number with the delivery postcode. */
  async fetch(input: TrackingInput, context: TrackingContext = {}): Promise<CarrierResult> {
    return input.trackingUrl || isTrackYourParcelNumber(normalizeTrackingNumber(input.number))
      ? this.fetchTrackYourParcel(input, context) : this.fetchPackage(input.number, context);
  }

  private run(context: TrackingContext, read: (signal: AbortSignal, timeoutMs: number) => Promise<CarrierResult>): Promise<CarrierResult> {
    // A read that fails to reach the site, or hangs, gets one more: the first gets half of the budget.
    return runSteps({ carrier: 'maersk-ecommerce', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }

  private async fetchTrackYourParcel(input: TrackingInput, context: TrackingContext): Promise<CarrierResult> {
    const pages = trackYourParcelPages(input, HOME);
    return this.run(context, async (signal, timeoutMs) => {
      const deadline = Date.now() + timeoutMs;
      for (const [index, page] of pages.entries()) {
        const { response, bytes } = await fetchBounded(page, { method: 'GET', signal, headers: {
          Accept: 'text/html,application/xhtml+xml', 'User-Agent': userAgentOf(this.options.userAgent),
        } }, { provider: TRACK_YOUR_PARCEL, timeoutMs: Math.max(1, Math.floor(deadline - Date.now())), maxBytes: TRACK_YOUR_PARCEL_MAX_BYTES,
          redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [301, 302, 303, 307, 308, 404] });
        if (response.status !== 200) throw new TransportError(TRACK_YOUR_PARCEL, 'TrackYourParcel moved its tracking page', { status: response.status });
        try {
          return parseTrackYourParcel(decodeText(bytes), input.number);
        } catch (error) {
          // The site finds a parcel only by the postcode as the shop wrote it: the other way to write it is asked next.
          if (!(error instanceof IndeterminateError) || index === pages.length - 1) throw error;
        }
      }
      throw new IndeterminateError(TRACK_YOUR_PARCEL);
    });
  }

  private async fetchPackage(raw: string, context: TrackingContext): Promise<CarrierResult> {
    const number = normalizeMaerskNumber(raw);
    return this.run(context, async (signal, timeoutMs) => {
      const { response, bytes } = await fetchBounded(`${MAERSK_API}${number}`, { method: 'GET', signal, headers: {
        Accept: 'application/json', 'Consumer-Key': MAERSK_CONSUMER_KEY, Origin: 'https://www.maersk.com',
        Referer: `${MAERSK_PAGE}${number}`, 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: MAERSK_MAX_BYTES,
        redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [301, 302, 303, 307, 308, 401, 404] });
      // An unknown parcel is a 404 with an empty body. A refused key or a moved
      // route is no answer about the parcel.
      if (response.status === 404 && bytes.length === 0) throw new NotFoundError(PROVIDER);
      if (response.status === 401) throw new TransportError(PROVIDER, 'Maersk eCommerce refused its consumer key', { status: response.status });
      if (response.status !== 200) throw new TransportError(PROVIDER, 'Maersk eCommerce tracking lookup moved', { status: response.status });
      let payload: unknown;
      try { payload = parseJsonBytes(bytes, PROVIDER); } catch (cause) { throw new SchemaError(PROVIDER, 'Maersk eCommerce returned invalid tracking JSON', { cause }); }
      return parseMaersk(payload, number);
    });
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new MaerskTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'maersk-ecommerce', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch({ number }, context),
      () => accepted(() => normalizeMaerskNumber(number))),
  };
};
