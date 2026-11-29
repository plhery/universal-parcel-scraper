import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import {
  CARRIER, normalizePengyuntongNumber, parsePengyuntong, parsePengyuntongSearch, PENGYUNTONG_MAX_BYTES, pengyuntongDetailUrl,
  pengyuntongSearchUrl, PROVIDER,
} from './parser.js';

export {
  normalizePengyuntongNumber, parsePengyuntong, parsePengyuntongSearch, pengyuntongDetailUrl, pengyuntongSearchUrl,
} from './parser.js';

const REDIRECTS = [301, 302, 303, 307, 308];
const GONE = [404, 410];
const DEFAULT_BUDGET_MS = 20_000;

export class PengyuntongTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** One page of the platform, the page alone: no session, cookie or account. */
  private async page(url: string, referer: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
    const { response, bytes } = await fetchBounded(url, { method: 'GET', signal, headers: {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', Referer: referer,
      'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: PENGYUNTONG_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: [...REDIRECTS, ...GONE, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
    // An unknown number is HTTP 200 too; a redirect or a missing page is a moved route.
    if (response.status !== 200) throw new TransportError(PROVIDER, 'Pengyuntong tracking lookup is unavailable', { status: response.status });
    return decodeText(bytes);
  }

  /** The search page, then the detail page it frames, within one share of the budget. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = Date.now() + timeoutMs;
    const search = pengyuntongSearchUrl(number);
    const waybillId = parsePengyuntongSearch(await this.page(search, 'http://www.pyt88888.com/', signal, timeoutMs));
    const detail = await this.page(pengyuntongDetailUrl(waybillId), search, signal, deadline - Date.now());
    return parsePengyuntong(detail, number, Date.now());
  }

  fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizePengyuntongNumber(raw);
    // A read that fails to reach the platform, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/** No recognition: the firm's waybills are seven bare digits, a shape many carriers share. */
export const adapter: AdapterFactory = (environment) => {
  const tracker = new PengyuntongTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
