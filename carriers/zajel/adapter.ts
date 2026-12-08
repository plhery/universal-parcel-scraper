import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isMissingReply, normalizeZajelNumber, parseZajel, PROVIDER, readZajelScans, ZAJEL_MAX_BYTES } from './parser.js';

export { normalizeZajelNumber, parseZajel, readZajelScans } from './parser.js';

/** The tracking service the results page asks for the shipment. */
export const ZAJEL_TRACKING = 'https://zajel.com/api/track';
/** The booking service the results page asks for the shipment's scans. */
export const ZAJEL_SCANS = 'https://zajel.com/services/prepaid/api/shipments/tracking';
const REDIRECTS = [301, 302, 303, 307, 308];
const REFUSED = [401, 403];
const GONE = [404, 405, 410];

/** The results page for one air waybill, sent as the referrer. */
export const zajelResultsUrl = (number: string) => `https://zajel.com/trackresults?${new URLSearchParams({ q: number, type: 'awb' })}`;

export class ZajelTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeZajelNumber(raw);
    const get = (url: string, signal: AbortSignal, timeoutMs: number, allow: readonly number[]) => fetchBounded(url, { method: 'GET', signal,
      headers: { Accept: 'application/json, text/plain, */*', Referer: zajelResultsUrl(number), 'User-Agent': userAgentOf(this.options.userAgent) } },
    { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: ZAJEL_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, ...REFUSED, ...GONE, 429, ...allow] });
    const refused = (status: number, what: string): never => {
      if (status === 429) throw new RateLimitedError(PROVIDER);
      if (REFUSED.includes(status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`, { status });
      throw new TransportError(PROVIDER, `${PROVIDER} ${what} moved`, { status });
    };

    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const started = performance.now();
      const left = () => timeoutMs - (performance.now() - started);
      const track = await get(`${ZAJEL_TRACKING}?${new URLSearchParams({ q: number, type: 'awb' })}`, signal, timeoutMs, [502]);
      const body = decodeText(track.bytes, 'utf-8');
      const missing = track.response.status === 502 && isMissingReply(body);
      if (track.response.status === 502 && !missing) throw new TransportError(PROVIDER, `${PROVIDER} tracking service failed`, { status: 502 });
      if (!missing && track.response.status !== 200) refused(track.response.status, 'tracking service');

      // The booking service's scans: a failure to reach or use it leaves the timeline's days, unless
      // the tracking service's answer was the one it gives a number it does not hold. A reply it
      // no longer writes as the page reads it is no such failure.
      let scans: CarrierEvent[] | null = null;
      try {
        const reply = await get(`${ZAJEL_SCANS}?${new URLSearchParams({ referenceNumber: number })}`, signal, left(), []);
        if (reply.response.status === 204) scans = [];
        else if (reply.response.status === 200) scans = readZajelScans(decodeText(reply.bytes, 'utf-8'));
        else refused(reply.response.status, 'booking service');
      } catch (error) {
        if (signal.aborted || missing || error instanceof SchemaError) throw error;
      }
      if (missing) {
        if (scans?.length === 0) throw new NotFoundError(PROVIDER);
        throw new TransportError(PROVIDER, `${PROVIDER} tracking service failed for a shipment its booking service holds`, { status: 502 });
      }
      return parseZajel(body, scans, number);
    };
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of
    // the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'zajel', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ZajelTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'zajel', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
