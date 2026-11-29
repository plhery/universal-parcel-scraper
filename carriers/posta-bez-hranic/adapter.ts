import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizePostaBezHranicNumber, parsePostaBezHranic, POSTA_BEZ_HRANIC_MAX_BYTES, postaBezHranicDetailUrl, PROVIDER } from './parser.js';

export { normalizePostaBezHranicNumber, parsePostaBezHranic, postaBezHranicDetailUrl } from './parser.js';

const DEFAULT_BUDGET_MS = 20_000;
const REDIRECTS = [301, 302, 303, 307, 308];

export class PostaBezHranicTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    // The page its form redirects to answers a GET directly; it speaks English when asked to.
    const { response, bytes } = await fetchBounded(postaBezHranicDetailUrl(number), { signal, headers: {
      Accept: 'text/html', 'Accept-Language': 'en', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs, maxBytes: POSTA_BEZ_HRANIC_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher,
      allowHttpStatuses: REDIRECTS });
    // A redirect is a moved tracker, not a missing package.
    if (response.status !== 200) throw new SchemaError(PROVIDER, 'Pošta bez hranic moved its tracking page', { status: response.status });
    return parsePostaBezHranic(decodeText(bytes), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizePostaBezHranicNumber(raw);
    // A read that fails to reach the tracker, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PostaBezHranicTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
