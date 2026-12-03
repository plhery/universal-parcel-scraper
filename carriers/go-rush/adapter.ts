import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { GO_RUSH_MAX_BYTES, normalizeGoRushNumber, parseGoRushReply, PROVIDER } from './parser.js';

export { normalizeGoRushNumber, parseGoRushReply } from './parser.js';

/** The home page whose tracking box asks the service, sent as the referrer. */
export const GO_RUSH_PAGE = 'https://gorushbn.com/';
/** Where the tracking box asks for one number. */
export const goRushLookup = (number: string) => `https://gorushbn.com/api/orders/track/${encodeURIComponent(number)}`;
const DEFAULT_BUDGET_MS = 15_000;
// The service's answer to a number it does not hold.
const MISSING = /no order found/i;

/** The error a JSON reply gives, if it is one. */
function errorOf(response: Response, body: string): string {
  if (!/^application\/json/i.test(response.headers.get('content-type') ?? '')) return '';
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) && typeof reply.error === 'string' ? reply.error : '';
  } catch {
    return '';
  }
}

export class GoRushTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeGoRushNumber(raw);
    return runSteps({ carrier: 'go-rush', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const { response, bytes } = await fetchBounded(goRushLookup(number), { signal,
        headers: { Accept: 'application/json', Referer: GO_RUSH_PAGE, 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, timeoutMs: remainingMs, maxBytes: GO_RUSH_MAX_BYTES, fetcher: this.options.fetcher, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 410, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
      const body = decodeText(bytes, 'utf-8');
      if (response.status === 404 && MISSING.test(errorOf(response, body))) throw new NotFoundError(PROVIDER);
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker moved`, { status: response.status });
      return parseGoRushReply(body, number);
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new GoRushTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'go-rush', recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context) };
};
