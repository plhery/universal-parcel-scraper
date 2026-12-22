import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isKimigoNotFound, KIMIGO_MAX_BYTES, normalizeKimigoNumber, parseKimigoReply, PROVIDER } from './parser.js';

export { normalizeKimigoNumber, parseKimigoReply } from './parser.js';

const ORIGIN = 'https://mypoint.kz';
/** The tracking page of one number, sent as the referrer. */
export const kimigoPage = (number: string) => `${ORIGIN}/tracking/${encodeURIComponent(number)}`;
/** Where the page reads an order. */
export const kimigoLookup = (number: string) => `${ORIGIN}/api/v1/tracking/${encodeURIComponent(number)}`;
const DEFAULT_BUDGET_MS = 15_000;

export class KimigoTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeKimigoNumber(raw);
    return runSteps({ carrier: 'kimigo', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const { response, bytes } = await fetchBounded(kimigoLookup(number), { signal,
        headers: { Accept: 'application/json', Referer: kimigoPage(number), 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, timeoutMs: remainingMs, maxBytes: KIMIGO_MAX_BYTES, fetcher: this.options.fetcher, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 410, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, 'MyPoint refused its guest request');
      const body = decodeText(bytes, 'utf-8');
      if (response.status === 404 && isKimigoNotFound(body)) throw new NotFoundError(PROVIDER);
      if (response.status !== 200) throw new TransportError(PROVIDER, 'MyPoint\'s tracker moved', { status: response.status });
      return parseKimigoReply(body);
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new KimigoTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'kimigo', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
