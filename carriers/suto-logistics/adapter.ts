import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { trustingIntermediates } from '../../core/transport/intermediates.js';
import { SECTIGO_DV_R36 } from '../homexpress/certificate.js';
import { normalizeSutoNumber, parseSutoPage, PROVIDER, SUTO_MAX_BYTES } from './parser.js';

export { normalizeSutoNumber, parseSutoPage, sutoWording } from './parser.js';
export { sutoStage } from './status.js';

/** The query page, which reads the waybill from its address. */
export const SUTO_PAGE = 'https://www.sut56.com/service-query';
export const sutoLookup = (number: string) => `${SUTO_PAGE}?${new URLSearchParams({ no: number })}`;
// The site sends its certificate without the intermediate, which Node does not fetch itself.
const trusting = trustingIntermediates([SECTIGO_DV_R36]);

/** One lookup as the page's form makes it, without a session. Only HTTP 200 is an answer. */
async function readSuto(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(sutoLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'zh-CN,zh;q=0.9',
      Referer: SUTO_PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: SUTO_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} query page is unavailable`, { status: response.status });
  return parseSutoPage(decodeText(bytes, 'utf-8'), number);
}

export class SutoTracker {
  readonly #fetcher: typeof fetch;

  /** The site is read trusting the intermediate its certificate needs, over the global fetch or a host's own fetcher. */
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    this.#fetcher = trusting(options.fetcher);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSutoNumber(raw);
    const options = { fetcher: this.#fetcher, userAgent: this.options.userAgent };
    const read = (signal: AbortSignal, timeoutMs: number) => readSuto(number, options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'suto-logistics', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SutoTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'suto-logistics', recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context) };
};
