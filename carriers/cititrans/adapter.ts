import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CITITRANS_MAX_BYTES, normalizeCititransNumber, parseCititransReply, PROVIDER } from './parser.js';

export { normalizeCititransNumber, parseCititransReply } from './parser.js';

/** The tracking page, sent as the referrer. */
export const CITITRANS_PAGE = 'https://www.cititrans.com/trajectory';
/** The lookup the page's e-commerce parcel tab posts numbers to. */
export const CITITRANS_LOOKUP = 'https://www.cititrans.com/dcat/trkOrderShow/getOrderTrackingOms';
/** The body the page posts for one number. */
export const cititransRequest = (number: string) => JSON.stringify({ nos: [{ waybillNo: number }] });
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required|acw_sc__v2|aliyun_waf|waf\.tencent/i;

/** One lookup as the page makes it. Only HTTP 200 is an answer. */
async function readCititrans(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(CITITRANS_LOOKUP, {
    method: 'POST', signal, body: cititransRequest(number),
    // The page sends its language and its site's type with every request.
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', lang: 'en_us', systemType: '1',
      Origin: 'https://www.cititrans.com', Referer: CITITRANS_PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: CITITRANS_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseCititransReply(body, number);
}

export class CititransTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCititransNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readCititrans(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'cititrans', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CititransTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'cititrans', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeCititransNumber(number))),
  };
};
