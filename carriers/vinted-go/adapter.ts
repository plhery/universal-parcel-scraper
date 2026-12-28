import { accepted, readerLanguage, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { PointDirectory } from '../../core/runner/pointDirectory.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { VINTED_GO_LANGUAGES, type VintedGoLanguage } from './language.js';
import {
  normalizeVintedGoNumber, parseVintedGoMapPoint, parseVintedGoMissing, PROVIDER, readVintedGo, VINTED_GO_MAX_BYTES, vintedGoPointText,
  type VintedGoPoint,
} from './parser.js';

// The service the tracker's search box asks before it opens a parcel's page.
export const VINTED_GO_ENDPOINT = 'https://carrier.vintedgo.com/public/v3/tracking_events/';
// The website's public map of lockers and shops, opened on one point by its id. Without a country it redirects to the
// visitor's own; the country does not limit the points it finds.
export const VINTED_GO_MAP = 'https://vintedgo.com/en/carrier-locations?country=fr&region=europe&selected_point=';
const MAP_TIMEOUT_MS = 3_000;
// What the map leaves of the lookup's time, so that its end never becomes the lookup's.
const MAP_RESERVE_MS = 500;
const REDIRECTS = [301, 302, 303, 307, 308];
// Cloudflare's challenge page, which can come instead of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>Just a moment/i;

export function vintedGoTrackingUrl(raw: string): string {
  return `${VINTED_GO_ENDPOINT}${normalizeVintedGoNumber(raw)}`;
}

export class VintedGoTracker {
  private readonly points = new PointDirectory(async ({ signal, timeoutMs }, id) => {
    const { bytes } = await fetchBounded(`${VINTED_GO_MAP}${id}`, { signal, headers: {
      Accept: 'text/x-component', RSC: '1', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs, maxBytes: VINTED_GO_MAX_BYTES, fetcher: this.options.fetcher });
    return parseVintedGoMapPoint(decodeText(bytes), id);
  }, MAP_TIMEOUT_MS);

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The parcel, with what the map tells of the point it waits at unless `enrich` is off. */
  async fetch(raw: string, context: TrackingContext = {}, language: VintedGoLanguage | 'en' = 'en', enrich = true): Promise<CarrierResult> {
    const url = vintedGoTrackingUrl(raw);
    const read = async (signal: AbortSignal, timeoutMs: number, remainingMs: number): Promise<CarrierResult> => {
      const startedAt = Date.now();
      // The scans are worded in the language asked for. English is asked: the map and the place rules read it,
      // and other languages leave the point a parcel is on its way to unnamed. The parser words them for the reader.
      const { response, bytes } = await fetchBounded(url, { signal, headers: {
        Accept: 'application/json', 'Accept-Language': 'en', 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: VINTED_GO_MAX_BYTES, redirect: 'manual',
        allowHttpStatuses: [...REDIRECTS, 404], fetcher: this.options.fetcher });
      const text = decodeText(bytes);
      if (response.status === 404) return parseVintedGoMissing(text, response.headers.get('content-type'));
      // A moved service says nothing about the parcel.
      if (response.status !== 200) throw new IndeterminateError(PROVIDER, 'Vinted Go tracking service moved');
      let reply: unknown;
      try {
        reply = JSON.parse(text);
      } catch (error) {
        if (CHALLENGE.test(text)) throw new ChallengeError(PROVIDER, 'Vinted Go answered with a browser challenge', { cause: error });
        throw new SchemaError(PROVIDER, 'Vinted Go returned a reply that is not JSON', { cause: error });
      }
      const { result, point } = readVintedGo(reply, raw, Date.now(), language);
      return point && enrich ? this.placed(result, point, signal, remainingMs - (Date.now() - startedAt)) : result;
    };
    // A request that fails to reach Vinted Go, or hangs, gets one more try: the
    // first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'vinted-go', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs), remainingMs) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs, remainingMs)),
    ]);
  }

  /**
   * The parcel with what the map adds of its point: the hours of one it waits at, and the name or the address the scans
   * leave out, as a redirected parcel's give the new point's address and id alone. The history stands without it.
   */
  private async placed(result: CarrierResult, point: VintedGoPoint, signal: AbortSignal, leftMs: number): Promise<CarrierResult> {
    const waits = result.current_stage === 'ready_for_pickup';
    const timeoutMs = Math.min(MAP_TIMEOUT_MS, Math.floor(leftMs) - MAP_RESERVE_MS);
    if (!point.id || (point.name && point.address && !waits) || timeoutMs < 500) return result;
    try {
      const mapped = await this.points.read({ timeoutMs, signal }, point.id);
      if (!mapped) return result;
      const named = vintedGoPointText({ name: point.name || mapped.name, address: point.address || mapped.address });
      return { ...result, ...(named ? { pickup_point: named } : {}), ...(waits && mapped.hours ? { pickup_hours: mapped.hours } : {}) };
    } catch {
      signal.throwIfAborted();
      return result;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new VintedGoTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'vinted-go', recordsSteps: true, steps: ['direct', 'retry'],
    // A reader of a language the service words its scans in reads them in it; any other reader in English.
    track: (input, context) => tracker.fetch(input.number, context, readerLanguage(input, VINTED_GO_LANGUAGES) ?? 'en'),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context, 'en', false),
      () => accepted(() => normalizeVintedGoNumber(number))),
  };
};
