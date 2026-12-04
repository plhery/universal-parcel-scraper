import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeYongmaNumber, parseYongmaReply, PROVIDER, YONGMA_MAX_BYTES } from './parser.js';

export { normalizeYongmaNumber, parseYongmaReply, yongmaCodeStage, yongmaStepStage } from './parser.js';

const SITE = 'https://ylis.yongmalogis.co.kr';
/** The tracking window the home page's waybill box opens for one number, sent as the referrer. */
export const yongmaPage = (number: string) => `${SITE}/cmm/modalDeliveryCargoTrace.do?${new URLSearchParams({ ordno: number })}`;
/** The task service the window asks once it has loaded. */
export const YONGMA_LOOKUP = `${SITE}/task/cmm/modalDeliveryCargoTrace/selectDeliveryCargoTrace.do`;
/** The JSON the window posts for one number: the number as `owr_ord_no`, the rest empty. */
export const yongmaRequest = (number: string) => JSON.stringify({ ord_dt: '', owr_cd: '', ord_no: '', owr_ord_no: number, call_type: '' });
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|awsWafCookieDomainList|gokuProps|acw_sc__v2/i;

/** One lookup as the window makes it. Only HTTP 200 is an answer. */
async function readYongma(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(YONGMA_LOOKUP, {
    method: 'POST', signal, body: yongmaRequest(number),
    headers: { Accept: '*/*', 'Content-Type': 'application/json', Origin: SITE, Referer: yongmaPage(number),
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: YONGMA_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseYongmaReply(body, number);
}

export class YongmaTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYongmaNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readYongma(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'yongma-logis', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YongmaTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'yongma-logis', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeYongmaNumber(number))),
  };
};
