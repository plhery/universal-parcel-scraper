import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { ADS_MAX_BYTES, normalizeAdsNumber, parseAdsReply, PROVIDER } from './parser.js';

export { normalizeAdsNumber, parseAdsReply } from './parser.js';

const ORIGIN = 'https://ads-intl.com';
/** The tracking page for one waybill, sent as the referrer. */
export const adsPage = (number: string) => `${ORIGIN}/track-shipment/?type=waybill&number=${encodeURIComponent(number)}`;
/** Where the page asks for one waybill. */
export const adsLookup = (number: string) => `${ORIGIN}/wp-json/ads/v1/tracking?type=waybill&number=${encodeURIComponent(number)}`;
const DEFAULT_BUDGET_MS = 15_000;

/** The error code of a JSON error reply, if it is one. */
function errorCode(response: Response, body: string): string | null {
  if (!/^application\/json/i.test(response.headers.get('content-type') ?? '')) return null;
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) && reply.ok === false && isRecord(reply.error) && typeof reply.error.code === 'string' ? reply.error.code : null;
  } catch {
    return null;
  }
}

export class AdsTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAdsNumber(raw);
    return runSteps({ carrier: 'ads-intl', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const { response, bytes } = await fetchBounded(adsLookup(number), { signal,
        headers: { Accept: 'application/json', Referer: adsPage(number), 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, timeoutMs: remainingMs, maxBytes: ADS_MAX_BYTES, fetcher: this.options.fetcher, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 410, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
      const body = decodeText(bytes, 'utf-8');
      const code = response.status === 200 ? null : errorCode(response, body);
      // The API names a number it does not hold, and one it will not look up; another reply is a moved tracker.
      if (response.status === 404 && code === 'not_found') throw new NotFoundError(PROVIDER);
      if (response.status === 400 && code === 'invalid_request') throw new InvalidInputError(PROVIDER, `${PROVIDER} refused the waybill`);
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker moved`, { status: response.status });
      return parseAdsReply(body, number);
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AdsTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'ads-intl', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
