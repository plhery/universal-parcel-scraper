import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, NotFoundError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { PointDirectory, withPointAddress } from '../../core/runner/pointDirectory.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { foxpostPointAddress, normalizeFoxpostNumber, PROVIDER, readFoxpost } from './parser.js';

const SITE = 'https://foxpost.hu';
const PAGE = `${SITE}/csomagkovetes/`;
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
  /** The page of a locker or point, by its path. */
  private readonly pointPages = new PointDirectory(async ({ signal, timeoutMs }, path) => {
    const { bytes } = await fetchBounded(SITE + path, { signal, headers: this.headers() },
      { provider: PROVIDER, timeoutMs, maxBytes: MAX_BYTES, fetcher: this.options.fetcher });
    return decodeText(bytes);
  });

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private headers() {
    return { 'User-Agent': userAgentOf(this.options.userAgent), Accept: 'text/html', 'Accept-Language': 'hu-HU,hu;q=0.9' };
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const budgetMs = context.budgetMs ?? BUDGET_MS;
    const startedAt = performance.now();
    const { result, pointPage } = await this.history(raw, { ...context, budgetMs });
    return withPointAddress(result, { leftMs: budgetMs - (performance.now() - startedAt), signal: context.signal }, async (point, request) => {
      const html = pointPage && await this.pointPages.read(request, pointPage);
      return html ? foxpostPointAddress(html, point) : null;
    });
  }

  /** The parcel's own page, without the page of the locker it names. */
  async history(raw: string, context: TrackingContext = {}): Promise<ReturnType<typeof readFoxpost>> {
    const number = normalizeFoxpostNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<ReturnType<typeof readFoxpost>> => {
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
