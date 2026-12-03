import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { KWICK_BOX_MAX_BYTES, kwickBoxRefusal, normalizeKwickBoxNumber, parseKwickBoxReply, PROVIDER } from './parser.js';

export { kwickBoxRefusal, kwickBoxStage, normalizeKwickBoxNumber, parseKwickBoxReply } from './parser.js';

/** The site the tracking box is on, sent as the origin. */
export const KWICK_BOX_SITE = 'https://www.kwick-box.com';
/** The page that opens one number, sent as the referrer. */
export const kwickBoxPage = (number: string) => `${KWICK_BOX_SITE}/${encodeURIComponent(number)}/`;
/** The service the page posts the number to. */
export const KWICK_BOX_LOOKUP = 'https://system.kwick-box.com/api/public/track';
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required|acw_sc__v2|aliyun_waf|waf\.tencent/i;

/** One lookup as the page makes it. HTTP 200 is a shipment and HTTP 400 a refusal; any other status is not an answer. */
async function readKwickBox(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(KWICK_BOX_LOOKUP, {
    method: 'POST', signal, body: JSON.stringify({ number }),
    headers: { Accept: 'application/json, text/plain', 'Content-Type': 'application/json;charset=UTF-8', Origin: KWICK_BOX_SITE,
      Referer: kwickBoxPage(number), 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: KWICK_BOX_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status === 400) throw kwickBoxRefusal(body);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseKwickBoxReply(body, number);
}

export class KwickBoxTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeKwickBoxNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readKwickBox(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'kwick-box', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new KwickBoxTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'kwick-box', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeKwickBoxNumber(number))),
  };
};
