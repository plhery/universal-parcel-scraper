import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeRedboxNumber, parseRedboxReply, PROVIDER, REDBOX_MAX_BYTES } from './parser.js';

export { normalizeRedboxNumber, parseRedboxReply } from './parser.js';

const ORIGIN = 'https://redbox.mv';
/** The tracking page for one number, sent as the referrer. */
export const redboxPage = (number: string) => `${ORIGIN}/tracking?tracking_number=${encodeURIComponent(number)}`;
/** Where the page asks for one number. */
export const redboxLookup = (number: string) => `https://postie.redbox.mv/api/public/tracking?tracking_number=${encodeURIComponent(number)}`;
const NOT_FOUND = /not found/i;
const DEFAULT_BUDGET_MS = 15_000;

export class RedboxTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeRedboxNumber(raw);
    return runSteps({ carrier: 'redbox-mv', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const { response, bytes } = await fetchBounded(redboxLookup(number), { signal,
        headers: { Accept: 'application/json, text/plain, */*', Origin: ORIGIN, Referer: redboxPage(number), 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, timeoutMs: remainingMs, maxBytes: REDBOX_MAX_BYTES, fetcher: this.options.fetcher, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 410, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
      const body = decodeText(bytes, 'utf-8');
      // The API's 404 names the number as not found; another 404 is a moved tracker.
      if (response.status === 404 && /^application\/json/i.test(response.headers.get('content-type') ?? '') && NOT_FOUND.test(body)) {
        throw new NotFoundError(PROVIDER);
      }
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker moved`, { status: response.status });
      return parseRedboxReply(body, number);
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new RedboxTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'redbox-mv', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
