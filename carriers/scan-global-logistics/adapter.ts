import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeScanGlobalNumber, parseScanGlobalReply, PROVIDER, SCAN_GLOBAL_MAX_BYTES } from './parser.js';

export { normalizeScanGlobalNumber, parseScanGlobalReply, scanGlobalStage } from './parser.js';

/** The tracking page, sent as the referrer. */
export const SCAN_GLOBAL_PAGE = 'https://tracking.scangl.com/';
/** The search the page makes for one booking number. */
export const scanGlobalLookup = (number: string) =>
  `https://tracking-api.scangl.com/api/bookings?${new URLSearchParams({ searchText: number, pageNumber: '1', pageSize: '10' })}`;
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required/i;
// The service refuses a search it will not run with HTTP 400 and its error code in JSON.
const REFUSAL = /^\s*\{[\s\S]*"errors"\s*:\s*\[\s*\{/;

/** One search as the page makes it. Only HTTP 200, and a refusal in the service's JSON, is an answer. */
async function readScanGlobal(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(scanGlobalLookup(number), {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/plain, */*', Origin: 'https://tracking.scangl.com', Referer: SCAN_GLOBAL_PAGE,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: SCAN_GLOBAL_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status === 200 || (response.status === 400 && REFUSAL.test(body))) return parseScanGlobalReply(body, number);
  throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
}

export class ScanGlobalTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeScanGlobalNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readScanGlobal(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'scan-global-logistics', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ScanGlobalTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'scan-global-logistics', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeScanGlobalNumber(number))),
  };
};
