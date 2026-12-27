import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, NotFoundError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { pickupHours } from '../../core/result/pickupHours.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { PointDirectory, withPointAddress } from '../../core/runner/pointDirectory.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import {
  normalizeFoxpostNumber, parseFoxpostPoints, PROVIDER, readFoxpost, ZONE, type FoxpostPoint, type FoxpostReading,
} from './parser.js';

const PAGE = 'https://foxpost.hu/csomagkovetes/';
/** The list of every locker and point that Foxpost publishes for web shops. */
export const FOXPOST_POINTS = 'https://cdn.foxpost.hu/foxplus.json';
// The list is about 7.5 MB, half a megabyte as it is sent.
const POINTS_MAX_BYTES = 16_000_000;
// The page is about 60 kB, with its styles inline.
const MAX_BYTES = 512 * 1024;
const BUDGET_MS = 15_000;
const REDIRECTS = [301, 302, 303, 307, 308];
// The tracker sends a Z number it does not know on to Packeta's tracker.
const PACKETA = /^https:\/\/tracking\.packeta\.com\/[a-z]{2}\/(Z\d{10})$/;

export function foxpostTrackingUrl(raw: string): string {
  return `${PAGE}?${new URLSearchParams({ code: normalizeFoxpostNumber(raw) })}`;
}

export class FoxpostTracker {
  private readonly points = new PointDirectory(async ({ signal, timeoutMs }) => {
    const { bytes } = await fetchBounded(FOXPOST_POINTS, { signal, headers: { ...this.headers(), Accept: 'application/json' } },
      { provider: PROVIDER, timeoutMs, maxBytes: POINTS_MAX_BYTES, fetcher: this.options.fetcher });
    return parseFoxpostPoints(parseJsonBytes(bytes, PROVIDER));
  });

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private headers() {
    return { 'User-Agent': userAgentOf(this.options.userAgent), Accept: 'text/html', 'Accept-Language': 'hu-HU,hu;q=0.9' };
  }

  /** The parcel, with the address and hours of the locker it waits in, which its page only names. */
  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const budgetMs = context.budgetMs ?? BUDGET_MS;
    const startedAt = performance.now();
    const { result, pointId, inLocker } = await this.history(raw, { ...context, budgetMs });
    let listed: FoxpostPoint | undefined;
    const placed = await withPointAddress(result, { leftMs: budgetMs - (performance.now() - startedAt), signal: context.signal }, async (point, request) => {
      const found = (await this.points.read(request))?.get(pointId);
      // The list's name has to be the one the parcel's page gives.
      if (found?.name === point) listed = found;
      return listed && `${point}\n${listed.address}`;
    });
    const week = inLocker ? listed?.week : undefined;
    const hours = week ? pickupHours({ time_zone: ZONE, read_at: new Date().toISOString(), week }) : null;
    return hours ? { ...placed, pickup_hours: hours } : placed;
  }

  /** The parcel's own page, without the list of lockers. */
  async history(raw: string, context: TrackingContext = {}): Promise<FoxpostReading> {
    const number = normalizeFoxpostNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<FoxpostReading> => {
      const { response, bytes } = await fetchBounded(foxpostTrackingUrl(number), { signal, headers: this.headers() }, {
        provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: MAX_BYTES, redirect: 'manual',
        allowHttpStatuses: [...REDIRECTS, 404, 410], fetcher: this.options.fetcher });
      if (REDIRECTS.includes(response.status)) {
        if (PACKETA.exec(response.headers.get('location') ?? '')?.[1] === number) {
          throw new NotFoundError(PROVIDER, 'Foxpost does not know this Packeta number', { reason: 'packeta_number' });
        }
        throw new IndeterminateError(PROVIDER, 'Foxpost tracking page moved');
      }
      // A missing page says nothing about the parcel.
      if (response.status !== 200) throw new IndeterminateError(PROVIDER, 'Foxpost tracking page is unavailable');
      return readFoxpost(decodeText(bytes), number);
    };
    // A request that fails to reach Foxpost, or hangs, gets one more try: the
    // first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'foxpost', budgetMs: context.budgetMs ?? BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new FoxpostTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'foxpost', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(async () => (await tracker.history(number, context)).result,
      () => accepted(() => normalizeFoxpostNumber(number))),
  };
};
