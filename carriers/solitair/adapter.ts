import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeSolitairWaybill, parseSolitairReply, PROVIDER, SOLITAIR_MAX_BYTES } from './parser.js';

export { normalizeSolitairWaybill, parseSolitairReply } from './parser.js';

/** The flight tracker, sent as the referrer. */
export const SOLITAIR_PAGE = 'https://flighttracker.solitairholding.com/';
/** The service the tracker's search posts to. */
export const SOLITAIR_LOOKUP = 'https://flighttracker.solitairholding.com/api/';
/** The body the tracker's search posts for one waybill. */
export const solitairLookupBody = (waybill: string) => JSON.stringify({ code: waybill });
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required|awswaf|captcha/i;

/** One lookup as the tracker's search makes it. HTTP 200 is an answer, and so is the 400 that says there is none. */
async function readSolitair(waybill: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(SOLITAIR_LOOKUP, {
    method: 'POST', signal, body: solitairLookupBody(waybill),
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json;charset=utf-8', language: 'en',
      Origin: 'https://flighttracker.solitairholding.com', Referer: SOLITAIR_PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: SOLITAIR_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200 && response.status !== 400) {
    throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseSolitairReply(body, waybill, response.status);
}

export class SolitairTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const waybill = normalizeSolitairWaybill(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readSolitair(waybill, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'solitair', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SolitairTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'solitair', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeSolitairWaybill(number))),
  };
};
