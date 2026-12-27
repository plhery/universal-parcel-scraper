import { accepted, readerLanguage, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import type { TrawlClient } from '../../core/transport/trawl.js';
import { PickupLocator } from '../la-poste/locator.js';
import { fetchChronopostEstimate } from './estimate.js';
import { CHRONOPOST_LANGUAGES, chronopostWorded } from './language.js';
import { CHRONOPOST_MAX_BYTES, CHRONOPOST_NAMESPACE, normalizeChronopostNumber, parseChronopostTrackingXml } from './parser.js';

// The official WSDL declares this read-only operation without account credentials.
const ENDPOINT = 'https://ws.chronopost.fr/tracking-cxf/TrackingServiceWS';
// A parcel still on its way to the recipient, which the public page can give a delivery day.
const ON_ITS_WAY: ReadonlySet<string> = new Set(['registered', 'accepted', 'in_transit', 'customs', 'out_for_delivery', 'failed_attempt']);
// Time kept back from the estimate for returning the history.
const RESERVE_MS = 500;

export class ChronopostTracker {
  private readonly locator: PickupLocator;

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string;
    trawl?: TrawlClient | null } = {}) {
    this.locator = new PickupLocator(options.fetcher, options.userAgent);
  }

  /** Recognition asks for the history alone, without the `extras` other pages add to it. */
  async fetch(raw: string, context: TrackingContext = {}, extras = true): Promise<CarrierResult> {
    const number = normalizeChronopostNumber(raw);
    const budgetMs = context.budgetMs ?? 15_000;
    const deadline = performance.now() + budgetMs;
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(ENDPOINT, {
        method: 'POST', signal,
        headers: { Accept: 'text/xml', 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '""',
          'User-Agent': userAgentOf(this.options.userAgent) },
        body: `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:trk="${CHRONOPOST_NAMESPACE}">`
          + `<soap:Body><trk:trackSkybillV2><language>fr_FR</language><skybillNumber>${number}</skybillNumber>`
          + '</trk:trackSkybillV2></soap:Body></soap:Envelope>',
      }, { provider: 'Chronopost tracking', timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        maxBytes: CHRONOPOST_MAX_BYTES, allowHttpStatuses: [404, 410], fetcher: this.options.fetcher });
      // An HTTP route failure is not the service's positive unknown-parcel reply.
      if ([404, 410].includes(response.status)) throw new IndeterminateError('Chronopost', 'Chronopost tracking endpoint is unavailable');
      return parseChronopostTrackingXml(decodeText(bytes), number);
    };
    // A request that fails to reach Chronopost, or hangs, gets one more try:
    // the first gets half of the budget, so the retry fits in the rest.
    let attempts = 0;
    const result = await runSteps({ carrier: 'chronopost', budgetMs, signal: context.signal,
      recorder: this.options.recorder }, [
      { id: 'direct', run: ({ signal, remainingMs, attempt }) => { attempts = attempt; return read(signal, firstAttemptMs(remainingMs)); } },
      networkRetryStep(({ signal, remainingMs, attempt }) => { attempts = attempt; return read(signal, remainingMs); }),
    ]);
    // A relay, locker or post office is of the Pickup network, whose hours La Poste's locator tells.
    if (extras && result.current_stage === 'ready_for_pickup') return this.locator.withHours(result, { leftMs: deadline - performance.now(), signal: context.signal });
    // The tracking service gives no delivery estimate but a chosen day or window; the public page
    // gives one while the parcel is on its way. A day before the newest scan's has passed.
    if (!extras || result.expected_delivery || !ON_ITS_WAY.has(result.current_stage ?? '')) return result;
    try {
      Object.assign(result, await fetchChronopostEstimate(number, { signal: context.signal, fetcher: this.options.fetcher,
        trawl: this.options.trawl, recorder: this.options.recorder, attempt: attempts + 1,
        userAgent: userAgentOf(this.options.userAgent), remainingMs: deadline - performance.now() - RESERVE_MS,
        notBefore: (result.last_update ?? result.events?.[0]?.local_time ?? '').slice(0, 10) }));
    } catch { /* The estimate is optional: the history stands without it, and its step says why. */ }
    context.signal?.throwIfAborted();
    return result;
  }
}

export const adapter: AdapterFactory = environment => {
  const options = { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent };
  const tracker = new ChronopostTracker({ ...options, trawl: environment.trawl });
  // HTTP recognition asks no estimate, and has no browser to ask it with.
  const browserless = new ChronopostTracker(options);
  return {
    id: 'chronopost', recordsSteps: true, steps: ['direct', 'retry', 'trawl', 'estimate'],
    // Asked in French, which the map reads; each scan is worded for an English reader from Chronopost's own sentences (`chronopostWorded`).
    track: async (input, context) => chronopostWorded(await tracker.fetch(input.number, context), readerLanguage(input, CHRONOPOST_LANGUAGES)),
    recognize: (number, context) => recognizeFromLookup(() => browserless.fetch(number, context, false),
      () => accepted(() => normalizeChronopostNumber(number))),
  };
};
