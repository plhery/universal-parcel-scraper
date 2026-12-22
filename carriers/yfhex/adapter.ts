import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeYfhexNumber, parseYfhexReply, PROVIDER, YFHEX_MAX_BYTES } from './parser.js';

export { normalizeYfhexNumber, parseYfhexReply, yfhexSentence, yfhexWording } from './parser.js';
export { yfhexCode, yfhexStage } from './status.js';

const SITE = 'https://www.yfhex.com';

/** The request the home page's express lookup sends for a number. */
export function yfhexLookup(number: string): string {
  return `https://api.yfhex.com:8443/getTracking?firstbillid=${encodeURIComponent(number)}`;
}

type Options = { fetcher?: typeof fetch; userAgent?: string };

/** One lookup as the home page makes it. Only HTTP 200 is an answer. */
async function readYfhex(number: string, options: Options, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(yfhexLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/plain, */*', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      Origin: SITE, Referer: `${SITE}/`, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: YFHEX_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking is unavailable`, { status: response.status });
  // The reply is JSON served as `text/html`.
  return parseYfhexReply(decodeText(bytes, 'utf-8'), number);
}

export class YfhexTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYfhexNumber(raw);
    const options = { fetcher: this.options.fetcher, userAgent: this.options.userAgent };
    const read = (signal: AbortSignal, timeoutMs: number) => readYfhex(number, options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'yfhex', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YfhexTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'yfhex', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context) };
};
