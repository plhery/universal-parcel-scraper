import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeYweNumber, parseYwe, PROVIDER, YWE_MAX_BYTES, yweEstimate, yweShowsEstimate } from './parser.js';

/** The tracking page, which opens a parcel from its `label` parameter. */
export const YWE_PAGE = 'https://www.yanwenexpress.com/tracking.html';
/** The lookup the page makes for the numbers it was given. */
export const YWE_API = 'https://www.yanwenexpress.com/server';
/** The page's second request, for the delivery estimate of a parcel on its way. */
export const YWE_ESTIMATE_API = 'https://www.yanwenexpress.com/data/getDeliveryTime';
const ESTIMATE_TIMEOUT_MS = 3_000;
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|awswaf|aws-waf-token|challenge\.js|<title>\s*(?:Request blocked|Access Denied)/i;

/** The page's request for one number. */
export function yweLookupUrl(number: string): string {
  return `${YWE_API}?${new URLSearchParams({ label: number })}`;
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'YWE answered with a browser check', { cause });
    throw new SchemaError(PROVIDER, 'YWE returned a reply that is not JSON', { cause });
  }
}

export class YweTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeYweNumber(raw);
    const budgetMs = context.budgetMs ?? 15_000;
    const deadline = performance.now() + budgetMs;
    let estimated = false;
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(yweLookupUrl(number), { method: 'GET', signal, headers: {
        Accept: 'application/json, text/javascript, */*; q=0.01', Referer: `${YWE_PAGE}?label=${number}`,
        'X-Requested-With': 'XMLHttpRequest', 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: YWE_MAX_BYTES,
        redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 404, 410] });
      // The lookup answers every number with HTTP 200; a redirect or a 404 is a moved route.
      if (response.status !== 200) throw new TransportError(PROVIDER, 'YWE tracking lookup moved', { status: response.status });
      const payload = json(decodeText(bytes));
      const result = parseYwe(payload, number);
      estimated = yweShowsEstimate(payload, number);
      return result;
    };
    // A read that fails to reach the site, or hangs, gets one more: the first gets half of the budget.
    const result = await runSteps({ carrier: 'ywe', budgetMs, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
    const estimate = estimated ? await this.estimate(number, deadline - performance.now(), context.signal) : null;
    return estimate ? { ...result, ...estimate } : result;
  }

  /** The delivery estimate the page asks for after the scans. The history stands without it. */
  private async estimate(number: string, leftMs: number, signal?: AbortSignal): Promise<ReturnType<typeof yweEstimate>> {
    if (leftMs < 500) return null;
    try {
      const { bytes } = await fetchBounded(YWE_ESTIMATE_API, { method: 'POST', signal, headers: {
        Accept: 'application/json', 'Content-Type': 'application/json', Referer: `${YWE_PAGE}?label=${number}`,
        'X-Requested-With': 'XMLHttpRequest', 'User-Agent': userAgentOf(this.options.userAgent),
      }, body: JSON.stringify({ waybillNumber: number }) }, { provider: PROVIDER,
        timeoutMs: Math.min(ESTIMATE_TIMEOUT_MS, Math.floor(leftMs)), maxBytes: 100_000, fetcher: this.options.fetcher });
      return yweEstimate(json(decodeText(bytes)));
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YweTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'ywe', recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context) };
};
