import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { carrierErrorKind, ChallengeError, IndeterminateError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps, type StepContext } from '../../core/runner/index.js';
import { paused } from '../../core/runner/pause.js';
import { PointDirectory, withPointAddress } from '../../core/runner/pointDirectory.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { ACS_MAX_BYTES, normalizeAcsNumber, parseAcsPoints, PROVIDER, readAcs, type AcsReading } from './parser.js';

/** The Cypriot site's English tracker. Its page carries the key the API wants. */
export const ACS_PAGE = 'https://cyp.acscourier.net/en/quick-access/non-registered-users/track-and-trace/';
export const ACS_SEARCH = 'https://api.acscourier.net/api/parcels/search/';
/** ACS's public directory of its branches, shops and lockers, about 4 MB of JSON. */
export const ACS_POINTS = 'https://api.acscourier.net/api/locators/branches';
const ORIGIN = 'https://cyp.acscourier.net';
const PAGE_MAX_BYTES = 1_000_000;
const POINTS_MAX_BYTES = 12_000_000;
/** The page's key has lived about six minutes; reuse it for less. */
const KEY_REUSE_MS = 4 * 60_000;
const DEFAULT_BUDGET_MS = 15_000;
/** The wait before a throttled search is sent again. The API names none, and refuses a lone search too, for a moment. */
const THROTTLE_WAIT_MS = 1_500;
/** What a search needs after a wait. */
const REQUEST_MS = 1_000;

/** The API refused a key this tracker had kept: a fresh page brings a new one. */
class AcsKeyExpiredError extends IndeterminateError {
  constructor() {
    super(PROVIDER, 'ACS Courier refused an expired tracking key');
    this.name = 'AcsKeyExpiredError';
  }
}

/** The key in the tracker's mount point, the `publicToken` the page's script sends as `X-Encrypted-Key`. */
export function acsPageKey(html: string): string {
  const mount = /<div\b[^>]*\bid="app-root"[^>]*>/i.exec(html)?.[0];
  const key = mount && /\bpublicToken="([A-Za-z0-9_-]{40,1000})"/.exec(mount)?.[1];
  if (key) return key;
  if (/<title>\s*Access Denied|errors\.edgesuite\.net/i.test(html)) {
    throw new ChallengeError(PROVIDER, 'ACS Courier refused the tracking page');
  }
  throw new SchemaError(PROVIDER, 'ACS Courier changed its tracking page');
}

export class AcsCourierTracker {
  private key?: { value: string; until: number };

  private readonly points = new PointDirectory(async ({ signal, timeoutMs }) => {
    const deadline = performance.now() + timeoutMs;
    // The search before it left its key.
    const key = this.key?.value ?? await this.loadKey(signal, timeoutMs, deadline);
    // In Greek, as the search writes a locker's address in its English replies too.
    const { bytes } = await fetchBounded(ACS_POINTS, { signal, headers: this.headers(key, 'el-GR') },
      { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(deadline - performance.now())), maxBytes: POINTS_MAX_BYTES, fetcher: this.options.fetcher });
    return parseAcsPoints(parseJsonBytes(bytes, PROVIDER));
  });

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The parcel, with the address of the point it waits at or was collected from, which ACS's directory holds. */
  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const budgetMs = context.budgetMs ?? DEFAULT_BUDGET_MS;
    const startedAt = performance.now();
    const { result, point } = await this.read(raw, { ...context, budgetMs });
    if (!point) return result;
    // Asked as for a parcel that waits at a named point: a collected one keeps its address too, and a branch may have only its code.
    const waiting: CarrierResult = { ...result, current_stage: 'ready_for_pickup', pickup_point: point };
    const placed = await withPointAddress(waiting, { leftMs: budgetMs - (performance.now() - startedAt), signal: context.signal },
      async (_point, request) => (await this.points.read(request))?.get(point));
    return placed === waiting ? result : { ...result, pickup_point: placed.pickup_point };
  }

  /** The parcel's own answer, without the directory. */
  async history(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    return (await this.read(raw, context)).result;
  }

  private async read(raw: string, context: TrackingContext): Promise<AcsReading> {
    const number = normalizeAcsNumber(raw);
    return runSteps({ carrier: 'acs-courier', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: step => this.lookup(number, step, false) },
      { id: 'refresh', recovers: error => error instanceof AcsKeyExpiredError, run: step => this.lookup(number, step, true) },
      { id: 'retry', recovers: error => carrierErrorKind(error) === 'rate_limited', run: async step => {
        // A wait that leaves no time for the search, or that the lookup's end cuts short, leaves the throttle as the answer.
        if (THROTTLE_WAIT_MS + REQUEST_MS > step.remainingMs || !await paused(THROTTLE_WAIT_MS, step.signal)) throw step.previousError;
        return this.lookup(number, { ...step, remainingMs: step.remainingMs - THROTTLE_WAIT_MS }, false);
      } },
    ]);
  }

  /** A new key, from the tracking page. */
  private async loadKey(signal: AbortSignal | undefined, timeoutMs: number, deadline: number): Promise<string> {
    this.key = undefined;
    const { response, bytes } = await fetchBounded(ACS_PAGE, { signal,
      headers: { Accept: 'text/html', 'User-Agent': userAgentOf(this.options.userAgent) } },
    { provider: PROVIDER, timeoutMs, maxBytes: PAGE_MAX_BYTES, fetcher: this.options.fetcher,
      allowHttpStatuses: [404, 410], retryTransient: true, deadline });
    // A missing page is a moved tracker, not a missing parcel.
    if (!response.ok) throw new TransportError(PROVIDER, 'ACS Courier tracking page is unavailable');
    const value = acsPageKey(decodeText(bytes));
    this.key = { value, until: Date.now() + KEY_REUSE_MS };
    return value;
  }

  private headers(key: string, language: string): Record<string, string> {
    return { Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent), Origin: ORIGIN,
      'X-Encrypted-Key': key,
      // The country of the site whose tracker the adapter loads.
      'X-Country': 'CY', 'Accept-Language': language };
  }

  private async lookup(number: string, step: StepContext, refresh: boolean): Promise<AcsReading> {
    const deadline = performance.now() + step.remainingMs;
    const timeoutMs = () => Math.max(1, Math.floor(deadline - performance.now()));
    const kept = !refresh && this.key && this.key.until > Date.now() ? this.key : undefined;
    const key = kept?.value ?? await this.loadKey(step.signal, timeoutMs(), deadline);
    const { response, bytes } = await fetchBounded(`${ACS_SEARCH}${number}`, { signal: step.signal, headers: this.headers(key, 'en-US') },
      { provider: PROVIDER, timeoutMs: timeoutMs(), maxBytes: ACS_MAX_BYTES, fetcher: this.options.fetcher,
        allowHttpStatuses: [404, 406], retryTransient: true, deadline });
    if (response.status === 406) {
      if (this.key?.value === key) this.key = undefined;
      if (kept) throw new AcsKeyExpiredError();
      throw new TransportError(PROVIDER, 'ACS Courier refused the key on its own tracking page');
    }
    // The API answers a request without the site's origin with 404; an unknown parcel is a 200.
    if (response.status === 404) throw new TransportError(PROVIDER, 'ACS Courier refused the tracking request');
    let payload: unknown;
    try { payload = parseJsonBytes(bytes, PROVIDER); }
    catch (cause) {
      if (/<title>\s*Access Denied|errors\.edgesuite\.net/i.test(decodeText(bytes.subarray(0, 64_000)))) {
        throw new ChallengeError(PROVIDER, 'ACS Courier refused the tracking request', { cause });
      }
      throw new SchemaError(PROVIDER, 'ACS Courier returned invalid tracking JSON', { cause });
    }
    return readAcs(payload, number);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new AcsCourierTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'acs-courier', recordsSteps: true, steps: ['direct', 'refresh', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.history(number, context),
      () => accepted(() => normalizeAcsNumber(number))) };
};
