import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeZebraNumber, parseZebraReply, PROVIDER, ZEBRA_MAX_BYTES } from './parser.js';

export { normalizeZebraNumber, parseZebraReply, zebraSentence, zebraSigner, zebraWording } from './parser.js';
export { zebraStage } from './status.js';

const ORIGIN = 'https://www.360zebra.com';

/** The request the tracking page sends for a number: a POST with the numbers in the query and no body. */
export function zebraLookup(number: string): string {
  return `${ORIGIN}/Tracking/TrackingStatus?trackingNbrs=${encodeURIComponent(number)}`;
}

type Options = { fetcher?: typeof fetch; userAgent?: string };

/** One lookup as the page makes it. Only HTTP 200 is an answer. */
async function readZebra(number: string, options: Options, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(zebraLookup(number), {
    // IIS refuses a POST without a length; an empty body sends `Content-Length: 0`.
    method: 'POST', body: '', signal,
    headers: { Accept: 'text/html, */*; q=0.01', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8', 'X-Requested-With': 'XMLHttpRequest',
      Origin: ORIGIN, Referer: `${ORIGIN}/web/tracking?trackingnbrs=${encodeURIComponent(number)}`, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: ZEBRA_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking is unavailable`, { status: response.status });
  return parseZebraReply(decodeText(bytes, 'utf-8'), number);
}

export class ZebraTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeZebraNumber(raw);
    const options = { fetcher: this.options.fetcher, userAgent: this.options.userAgent };
    const read = (signal: AbortSignal, timeoutMs: number) => readZebra(number, options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: '360zebra', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ZebraTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: '360zebra', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeZebraNumber(number))) };
};
