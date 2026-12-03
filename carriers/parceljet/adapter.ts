import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeParceljetNumber, PARCELJET_MAX_BYTES, parseParceljetReply, PROVIDER } from './parser.js';

export { normalizeParceljetNumber, parseParceljetReply } from './parser.js';

/** Parceljet's tracking page, and the service its script posts numbers to. */
export const PAGE = 'https://www.parceljet.com/track';
export const LOOKUP = 'https://admin.parceljet.com/psj-cloud-web/api/method=com.psj.biz.track.get';
const BLOCK = /<html|cloudflare|attention required|just a moment|captcha/i;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST',
      signal,
      headers: { Accept: '*/*', 'Content-Type': 'application/json', Origin: 'https://www.parceljet.com', Referer: 'https://www.parceljet.com/',
        'User-Agent': userAgentOf(this.options.userAgent) },
      body: JSON.stringify({ t: Date.now(), serviceBillNo: number }),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: PARCELJET_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    const body = decodeText(bytes, 'utf-8');
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    if (response.status === 403 && BLOCK.test(body.slice(0, 4000))) throw new ChallengeError(PROVIDER, 'Parceljet answered with a block page');
    // A redirect, a refusal or a missing route is a moved or unavailable service.
    if (response.status !== 200) throw new TransportError(PROVIDER, 'Parceljet tracking is unavailable', { status: response.status });
    if (!body.trimStart().startsWith('{')) {
      if (BLOCK.test(body.slice(0, 4000))) throw new ChallengeError(PROVIDER, 'Parceljet answered with a block page');
      throw new SchemaError(PROVIDER, 'Parceljet answered with a page instead of its tracking reply');
    }
    return parseParceljetReply(body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeParceljetNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeParceljetNumber(number))),
  };
};
