import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, NotFoundError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { trawlPageStep } from '../../core/transport/trawlPage.js';
import type { TrawlClient } from '../../core/transport/trawl.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { DPDTracker } from '../dpd/adapter.js';
import { DPD_PT_MAX_BYTES, normalizeDpdPtNumber, parseDpdPt, PROVIDER } from './parser.js';
import { sharedDpdPtPoints, type DpdPtPoints } from './points.js';

/** DPD Portugal's tracker in Portuguese; its search form sends the browser to this address with the reference. */
export const DPD_PT_TRACKER = 'https://tracking.dpd.pt/pt';
const REDIRECTS = [301, 302, 303, 307, 308];
// The page answers an unknown reference itself: a missing page is not a missing parcel.
const GONE = [404, 410];
/** DPD parcel numbers from DPD Portugal's sending depots, 0955 to 0988. */
const PORTUGUESE_DEPOT = /^09(?:5[5-9]|[67]\d|8[0-8])\d{10}$/;

/** The most an answer waits for the list of pickup points, and what it leaves of the budget. */
const POINTS_WAIT_MS = 13_000;
const POINTS_RESERVE_MS = 1_000;

/** A lookup of a DPD parcel number in DPD's group-wide guest service. */
export type DpdPtGroupLookup = (number: string, context: TrackingContext) => Promise<CarrierResult>;

/** The tracker's page for one reference, in Portuguese. */
export function dpdPtLookupUrl(number: string): string {
  return `${DPD_PT_TRACKER}?${new URLSearchParams({ reference: number })}`;
}

export class DpdPtTracker {
  constructor(private readonly options: {
    fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; trawl?: TrawlClient | null; group?: DpdPtGroupLookup;
    points?: Pick<DpdPtPoints, 'find'>;
  } = {}) {}

  /** The parcel with the address and hours of the pickup point its page only names, when the list of points has that name once. */
  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const startedAt = performance.now();
    const budgetMs = context.budgetMs ?? (this.options.trawl ? 60_000 : 15_000);
    const result = await this.read(raw, budgetMs, context.signal);
    const name = result.pickup_point;
    const point = name && await this.options.points?.find(name, { signal: context.signal,
      timeoutMs: Math.min(POINTS_WAIT_MS, budgetMs - POINTS_RESERVE_MS - (performance.now() - startedAt)) });
    if (!point) return result;
    return { ...result, pickup_point: `${name}\n${point.address}`,
      ...(point.hours && result.current_stage === 'ready_for_pickup' ? { pickup_hours: point.hours } : {}) };
  }

  /**
   * A parcel from one of DPD Portugal's own depots that the page does not know yet is asked of DPD's
   * group-wide guest service, which holds it from the order on, before DPD Portugal's first scan.
   */
  private async read(raw: string, budgetMs: number, callerSignal: AbortSignal | undefined): Promise<CarrierResult> {
    const number = normalizeDpdPtNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(dpdPtLookupUrl(number), { method: 'GET', signal, headers: {
        Accept: 'text/html', 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: DPD_PT_MAX_BYTES,
        redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, ...GONE] });
      if (REDIRECTS.includes(response.status)) throw new TransportError(PROVIDER, 'DPD Portugal redirected its tracking page', { status: response.status });
      if (GONE.includes(response.status)) throw new IndeterminateError(PROVIDER, 'DPD Portugal tracking page is unavailable', { status: response.status });
      return parseDpdPt(decodeText(bytes), number);
    };
    // A lookup that fails to reach the tracker, or hangs, gets one more try:
    // the first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'dpd-pt', budgetMs, signal: callerSignal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(this.options.trawl ? Math.min(15_000, remainingMs) : remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, this.options.trawl ? Math.min(7_500, remainingMs) : remainingMs)),
      trawlPageStep({ ...this.options, provider: PROVIDER, url: dpdPtLookupUrl(number), maxBytes: DPD_PT_MAX_BYTES,
        parse: html => parseDpdPt(html, number) }),
      {
        id: 'group',
        enabled: Boolean(this.options.group) && PORTUGUESE_DEPOT.test(number),
        recovers: error => error instanceof NotFoundError,
        // The group's not-found agrees with the page's, whose answer stands.
        run: ({ signal, remainingMs, previousError }) => this.options.group!(number, { signal, budgetMs: remainingMs })
          .catch((error: unknown) => { throw error instanceof NotFoundError ? previousError : error; }),
      },
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  // DPD's guest service answers for the whole group; Belgium's unit asks it alone.
  const group = new DPDTracker({ country: 'BE', fetcher: environment.fetcher, userAgent: environment.userAgent });
  const tracker = new DpdPtTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent,
    trawl: environment.trawl, group: (number, context) => group.guest(number, context), points: sharedDpdPtPoints(environment) });
  // Recognition reads DPD Portugal's page, then DPD's group service for an order from its own depots that the page does not show
  // yet: the group's recognition leaves a parcel DPD places in Portugal to this unit. TRAWL is left to tracking.
  const http = new DpdPtTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent,
    group: (number, context) => group.guest(number, context) });
  return {
    id: 'dpd-pt', recordsSteps: true, steps: ['direct', 'retry', 'trawl', 'group'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => http.fetch(number, context),
      () => accepted(() => normalizeDpdPtNumber(number))),
  };
};
