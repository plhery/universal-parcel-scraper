import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { BIC_LOGI_MAX_BYTES, normalizeBicLogiNumber, parseBicLogiPage, PROVIDER } from './parser.js';

export { normalizeBicLogiNumber, parseBicLogiPage } from './parser.js';

/** The page that shows one number's delivery, as the tracker's search form redirects to it. */
export const bicLogiStatusUrl = (number: string): string => `https://trace.delivery-tms.jp/status?voucher=${encodeURIComponent(number)}`;
// A bot check a host or firewall could put in place of the page.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|awsWafCookieDomainList|gokuProps|acw_sc__v2|aliyun_waf/i;
const DEFAULT_BUDGET_MS = 15_000;

async function readBicLogi(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(bicLogiStatusUrl(number), {
    method: 'GET', signal, headers: { Accept: 'text/html', 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: BIC_LOGI_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 429, 500, 502, 503] });
  const page = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(page.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'BicLogi Service answered with a browser check');
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  // A redirect or an error page is the route failing, never a missing delivery.
  if (response.status !== 200) throw new TransportError(PROVIDER, 'BicLogi Service tracking is unavailable', { status: response.status });
  return parseBicLogiPage(page, number);
}

export class BicLogiTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeBicLogiNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readBicLogi(number, this.options, signal, timeoutMs);
    // A read that fails to reach the tracker, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new BicLogiTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
