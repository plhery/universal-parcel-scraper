import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ECOHAI_MAX_BYTES, ecohaiRefusal, normalizeEcohaiNumber, parseEcohaiReply, PROVIDER } from './parser.js';

export { ecohaiRefusal, ecohaiStage, normalizeEcohaiNumber, parseEcohaiReply } from './parser.js';

/** The site of the tracking page, sent as the origin. */
export const ECOHAI_SITE = 'https://client.ecohai.co.jp';
/** The request the page makes for one number. */
export const ecohaiLookup = (number: string) =>
  `https://delivery.api.pickgo.cb-cloud.com/api/consumer/v1/ecohai/tracking_numbers/${encodeURIComponent(number)}`;
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|awsWafCookieDomainList|gokuProps|acw_sc__v2|aliyun_waf/i;

/** One lookup as the page makes it. HTTP 200 is a parcel and an error with a JSON title a refusal. */
async function readEcohai(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(ecohaiLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'application/json', Origin: ECOHAI_SITE, Referer: `${ECOHAI_SITE}/`, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: ECOHAI_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 422, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status === 200) return parseEcohaiReply(body, number);
  const refusal = [400, 404, 422].includes(response.status) ? ecohaiRefusal(body) : null;
  if (refusal) throw refusal;
  throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
}

export class EcohaiTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeEcohaiNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readEcohai(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'ecohai', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new EcohaiTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'ecohai', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeEcohaiNumber(number))),
  };
};
