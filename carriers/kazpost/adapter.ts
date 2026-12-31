import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import type { PickupHours } from '../../core/result/pickupHours.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, isNetworkFailure } from '../../core/runner/networkRetry.js';
import { PointDirectory, withPointAddress } from '../../core/runner/pointDirectory.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { KAZPOST_OFFICES, kazpostOfficeHours, kazpostOffices, officeOf } from './offices.js';
import { KAZPOST_MAX_BYTES, kazpostJson, normalizeKazpostNumber, parseKazpost, PROVIDER } from './parser.js';

/** The tracking API post.kz's tracking page reads: an item's summary, and its scans under `/events`. */
export const KAZPOST_TRACKING_API = 'https://post.kz/external-api/tracking/api/v2/';
const REDIRECTS = [301, 302, 303, 307, 308];
// A missing route is not a missing item: the API answers unknown numbers with a notice.
const GONE = [404, 410];
const GATEWAY = [502, 504];
const BUDGET_MS = 15_000;

/** A failure worth one more try: the request did not reach the API, or its gateway gave up. */
function retried(error: unknown): boolean {
  return isNetworkFailure(error) || (error instanceof UpstreamHttpError && GATEWAY.includes(error.status));
}

export function kazpostUrls(number: string): { summary: string; history: string } {
  const summary = `${KAZPOST_TRACKING_API}${encodeURIComponent(number)}`;
  return { summary, history: `${summary}/events` };
}

export class KazpostTracker {
  /** The finder's offices for a name. */
  readonly #offices = new PointDirectory(async ({ signal, timeoutMs }, name) => {
    const { bytes } = await fetchBounded(KAZPOST_OFFICES, { method: 'POST', signal, body: JSON.stringify({ address: name }), headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs, maxBytes: KAZPOST_MAX_BYTES, fetcher: this.options.fetcher });
    return kazpostOffices(parseJsonBytes(bytes, PROVIDER));
  });

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async #get(url: string, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
    const { response, bytes } = await fetchBounded(url, { method: 'GET', signal, headers: {
      // Russian, the language of the dictionary the scans are worded from.
      Accept: 'application/json', 'Accept-Language': 'ru', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs, maxBytes: KAZPOST_MAX_BYTES, redirect: 'manual',
      allowHttpStatuses: [...REDIRECTS, ...GONE, 403], fetcher: this.options.fetcher });
    if (REDIRECTS.includes(response.status)) throw new IndeterminateError(PROVIDER, 'Kazpost sent the lookup to another page');
    if (GONE.includes(response.status)) throw new TransportError(PROVIDER, 'Kazpost\'s tracking API is unavailable', { status: response.status });
    if (response.status === 403) throw new ChallengeError(PROVIDER, 'Kazpost refused the lookup', { status: 403 });
    const body = decodeText(bytes);
    if (!body.trim()) throw new IndeterminateError(PROVIDER, 'Kazpost returned an empty reply');
    return kazpostJson(body);
  }

  /** The item, with the opening hours of the office it waits at, which its history only names. */
  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const budgetMs = context.budgetMs ?? BUDGET_MS;
    const startedAt = performance.now();
    const result = await this.history(raw, { ...context, budgetMs });
    let hours: PickupHours | null = null;
    await withPointAddress(result, { leftMs: budgetMs - (performance.now() - startedAt), signal: context.signal }, async (point, request) => {
      const office = officeOf(point, await this.#offices.read(request, point.split('\n')[0]) ?? []);
      hours = office && kazpostOfficeHours(office, new Date());
      return null;
    });
    return hours ? { ...result, pickup_hours: hours } : result;
  }

  /** The item's summary and scans, without the office finder. */
  async history(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeKazpostNumber(raw);
    const urls = kazpostUrls(number);
    const read = async (signal: AbortSignal, remainingMs: number): Promise<CarrierResult> => {
      const timeoutMs = Math.max(1, Math.floor(remainingMs));
      // Both at once, as either can take seconds longer than usual. When one
      // fails, the other is not left running.
      const sibling = new AbortController();
      const both = AbortSignal.any([signal, sibling.signal]);
      try {
        const [summary, history] = await Promise.all([this.#get(urls.summary, both, timeoutMs), this.#get(urls.history, both, timeoutMs)]);
        return parseKazpost(summary, history, number);
      } finally {
        sibling.abort();
      }
    };
    // A request that fails to reach the API, hangs or meets its gateway's
    // timeout gets one more try: the first gets half of the budget, so the
    // retry fits in the rest.
    return runSteps({ carrier: 'kazpost', budgetMs: context.budgetMs ?? BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      { id: 'retry', recovers: retried, run: ({ signal, remainingMs }) => read(signal, remainingMs) },
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new KazpostTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'kazpost', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: async (number, context) => {
      let announced = false;
      const answer = await recognizeFromLookup(async () => {
        const result = await tracker.history(number, context);
        announced = result.current_stage === 'registered';
        return result;
      }, () => accepted(() => normalizeKazpostNumber(number)));
      // An item its sender announced has no scan yet. Kazpost holds it all the same: it says so of a number it doesn't know.
      return announced && !answer.known ? { known: true, lastActivityAt: null } : answer;
    },
  };
};
